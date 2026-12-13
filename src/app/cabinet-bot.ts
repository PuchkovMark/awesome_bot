import { requestListener } from '../http/request-listener';
import { setTimeout as delay } from 'node:timers/promises';
import {
  cabinetSnapshot,
  localChat,
  memberChats,
  memberReport,
  messagesToday,
} from '../storage/cabinet-participants';
import { metricsWindow } from '../core/chat-request-metrics';
import { cabinetReports } from './cabinet-reports';
import { cabinetReportSection } from '../contracts/cabinet-report-section';
import { cabinetBudgets } from './cabinet-budget';
import { cabinetResets } from '../storage/cabinet-resets';
import { cabinetSettings } from './cabinet-settings';
import { createTraceDiagnostics } from '../core/response-tracing/diagnostics';
import { StorageError } from '../storage/errors';
import { once } from 'node:events';
import { chmod } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { CabinetCall, CabinetResult } from '../contracts/cabinet-bot';
import {
  cabinetProtocol,
  cabinetReadinessPath,
  cabinetQuery,
  vkId,
} from '../contracts/cabinet-bot';
import type { UserId, ChatId } from '../contracts/identifiers';
import type { createAuthorizationService } from '../core/authorization/service';
import { lifecycleBackend } from '../storage/lifecycle-store';
import type { Storage } from '../storage/types';
import { readBody } from '../web/http';
import { removeStaleSocket } from './unix-socket';

export function cabinetOperations(options: {
  storage: Storage;
  authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  ownerId: UserId;
  group: (id: ChatId) => boolean;
  chatTitles?: (ids: readonly ChatId[]) => Promise<ReadonlyMap<ChatId, string>>;
  memberNames?: (ids: readonly UserId[]) => Promise<ReadonlyMap<UserId, string>>;
  lifecycle?: ReturnType<typeof import('../core/lifecycle/service').createLifecycleService>;
  commands?: ReturnType<typeof import('./owner-commands').createOwnerCommands>;
  clock?: () => number;
}): CabinetCall {
  const diagnostics = createTraceDiagnostics(options);
  const reports = cabinetReports(options);
  const budgets = cabinetBudgets(options);
  return async (actor, query, binding, signal) => {
    if (query.operation === 'watch') {
      const deadline = performance.now() + 15_000;
      do {
        if (signal?.aborted) break;
        if (
          query.view === 'owner' &&
          (actor !== options.ownerId ||
            !options.authorization.checkInstallationOwner(actor, 'service.chats.read').allowed)
        )
          return { ok: false, error: 'forbidden' };
        const snapshot = cabinetSnapshot(
          options.storage,
          actor,
          query,
          options.group,
          (options.clock ?? Date.now)(),
        );
        if (!snapshot)
          return { ok: false, error: query.view === 'local' ? 'forbidden' : 'stale_request' };
        if (snapshot.cursor !== query.cursor || performance.now() >= deadline)
          return { ok: true, value: snapshot };
        await delay(600, undefined, { signal }).catch(() => undefined);
      } while (!signal?.aborted);
      return { ok: false, error: 'unavailable' };
    }
    if (query.operation === 'member_chats') {
      const read = () => memberChats(options.storage, actor, options.group, query.after);
      let page = read();
      if (page.chats.length && options.chatTitles) {
        const initial = new Map(page.chats.map((row) => [row.chatId, row.generation]));
        const titles = await options.chatTitles([...initial.keys()]).catch(() => undefined);
        page = read();
        for (const row of page.chats)
          if (initial.get(row.chatId) === row.generation)
            row.title = titles?.get(row.chatId) ?? row.title;
      }
      const now = (options.clock ?? Date.now)();
      for (const row of page.chats) row.todayMessages = messagesToday(options.storage, row, now);
      return { ok: true, value: page };
    }
    if (query.operation === 'local_chat' || query.operation === 'local_report') {
      if (!options.group(query.chatId)) return { ok: false, error: 'forbidden' };
      const allowed = () => localChat(options.storage, actor, query);
      let chat = allowed();
      if (!chat) return { ok: false, error: 'forbidden' };
      if (query.operation === 'local_chat') {
        if (!chat.title && options.chatTitles) {
          const titles = await options.chatTitles([chat.chatId]).catch(() => undefined);
          chat = allowed();
          if (!chat) return { ok: false, error: 'forbidden' };
          chat.title ??= titles?.get(chat.chatId) ?? null;
        }
        return { ok: true, value: { chat } };
      }
      const report = reports(query, query.period);
      if (!allowed()) return { ok: false, error: 'forbidden' };
      return report
        ? { ok: true, value: cabinetReportSection(report, query.section) }
        : { ok: false, error: 'unavailable' };
    }
    if (query.operation === 'members') {
      if (
        !options.group(query.chatId) ||
        (query.view === 'owner' &&
          (actor !== options.ownerId ||
            !options.authorization.checkInstallationOwner(actor, 'service.chats.read').allowed))
      )
        return { ok: false, error: 'forbidden' };
      const now = (options.clock ?? Date.now)();
      const window = metricsWindow(
        query.period,
        query.section === 'activity' &&
          query.asOf !== undefined &&
          query.asOf >= now - (now % 86_400_000)
          ? Math.min(now, query.asOf)
          : now,
      );
      const read = () =>
        memberReport(
          options.storage,
          actor,
          query,
          query.view === 'local',
          window,
          query.section ? undefined : query.after,
          query.section ? query : undefined,
          now,
        );
      let report = read();
      if (!report)
        return { ok: false, error: query.view === 'owner' ? 'stale_request' : 'forbidden' };
      const ids = report.members.filter((row) => !row.name).map((row) => row.user);
      if (ids.length && options.memberNames) {
        const names = await options.memberNames(ids).catch(() => undefined);
        report = read();
        if (!report)
          return { ok: false, error: query.view === 'owner' ? 'stale_request' : 'forbidden' };
        for (const row of report.members) row.name ??= names?.get(row.user) ?? null;
      }
      return { ok: true, value: report };
    }
    if (
      actor !== options.ownerId ||
      !options.authorization.checkInstallationOwner(actor, 'service.chats.read').allowed
    )
      return { ok: false, error: 'forbidden' };
    if (query.operation !== 'chats') {
      try {
        if (query.operation === 'report') {
          if (!options.authorization.checkInstallationOwner(actor, 'usage.read').allowed)
            return { ok: false, error: 'forbidden' };
          const value = reports(query, query.period);
          return value ? { ok: true, value } : { ok: false, error: 'unavailable' };
        }
        if (query.operation === 'budget' || query.operation === 'set_budget')
          return await budgets(actor, query);
        if ('revision' in query && query.operation !== 'continue_chat') {
          const life = options.lifecycle;
          if (
            !binding ||
            !/^[A-Za-z0-9_-]{43}$/u.test(binding) ||
            !life ||
            !options.group(query.chatId)
          )
            return { ok: false, error: 'forbidden' };
          const value = cabinetResets(options.storage, actor, binding, query, (commit) =>
            life.decidePaused(query, actor, 'new', commit),
          );
          return { ok: true, value };
        }
        if (query.operation !== 'diagnostics')
          return await cabinetSettings(
            options.storage,
            actor,
            query,
            options.group(query.chatId),
            options.commands,
          );
        const scope = lifecycleBackend(options.storage).current(query.chatId);
        if (scope.generation !== query.generation) return { ok: false, error: 'stale_request' };
        const context = options.authorization.context({ kind: 'owner', userId: actor, scope });
        const result = await diagnostics.card(context);
        return result.allowed
          ? { ok: true, value: result.value }
          : { ok: false, error: 'forbidden' };
      } catch (error) {
        if (
          error instanceof StorageError &&
          (error.code === 'stale_scope' || error.code === 'uncertain_connection')
        )
          return { ok: false, error: 'stale_request' };
        throw error;
      }
    }
    const now = (options.clock ?? Date.now)();
    const day = now - (now % 86_400_000);
    const readPage = () =>
      lifecycleBackend(options.storage).cabinetChats(query.after ?? '', day, 51);
    let rows = readPage();
    const generations = new Map(rows.slice(0, 50).map((row) => [row.chatId, row.generation]));
    let titles: ReadonlyMap<ChatId, string> | undefined;
    if (options.chatTitles && generations.size) {
      titles = await options.chatTitles([...generations.keys()]).catch(() => undefined);
      // Во время запроса к VK владелец мог сбросить подключение или изменить его режим.
      rows = readPage();
    }
    const chats = rows.slice(0, 50).map((row) => {
      const group = options.group(row.chatId);
      return {
        ...row,
        title:
          (generations.get(row.chatId) === row.generation ? titles?.get(row.chatId) : null) ??
          row.title,
        ...(group && { todayMessages: messagesToday(options.storage, row, now) }),
        platform: 'vk' as const,
        kind: group ? ('group' as const) : ('private' as const),
        mode: group ? row.mode : null,
        enabled: row.enabled === 1,
      };
    });
    return {
      ok: true,
      value: { chats, day, through: now, next: rows.length > 50 ? chats[49]!.chatId : null },
    };
  };
}

export async function startCabinetSocket(path: string, call: CabinetCall) {
  const server = createServer(
    { requestTimeout: 5000, headersTimeout: 5000 },
    requestListener(async (req, res) => {
      if (req.method === 'GET' && req.url === cabinetReadinessPath) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ready: true, protocol: cabinetProtocol }));
        return;
      }
      let result: CabinetResult = { ok: false, error: 'invalid_request' };
      try {
        if (req.method === 'POST' && req.url === '/v1/cabinet') {
          const { actor, binding, ...body } = await readBody(req);
          const query = cabinetQuery(body);
          if (query && vkId(actor)) {
            const disconnect = new AbortController();
            res.once('close', () => disconnect.abort());
            if (res.destroyed) disconnect.abort();
            result = await call(
              actor,
              query,
              typeof binding === 'string' ? binding : undefined,
              disconnect.signal,
            );
          }
        }
      } catch {
        result = { ok: false, error: 'unavailable' };
      }
      if (res.destroyed) return;
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result));
    }),
  );
  await removeStaleSocket(path);
  server.listen(path);
  await once(server, 'listening');
  try {
    await chmod(path, 0o660);
  } catch (error) {
    server.close();
    throw error;
  }
  return () =>
    new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
}
