import { parseOperatorRequest } from '../contracts/owner-operator';
import { randomUUID } from 'node:crypto';
import { createTraceDiagnostics } from '../core/response-tracing/diagnostics';
import type { createLifecycleService } from '../core/lifecycle/service';
import { StorageError } from '../storage/errors';
import { parseServiceRequest, serviceRecord } from '../contracts/bot-service';

import { introductionStore } from '../storage/chat-introduction-store';
import type { ChatId, UserId } from '../contracts/index';
import type { BotServiceRequest, ServiceReply, ServiceHandler } from '../contracts/bot-service';
import type { createAuthorizationService, createTokenBudgetAdministration } from '../core/index';
import type { Storage } from '../storage/index';
import { lifecycleBackend } from '../storage/lifecycle-store';

export type ReadRequest = Exclude<
  BotServiceRequest,
  | { operation: 'status' | 'restart' | 'force_restart' }
  | import('../contracts/owner-commands').OwnerCommand
>;
function jsonNumbers(value: unknown): unknown {
  // Сохраняем точность счётчиков, превышающих точность JSON.
  return JSON.parse(
    JSON.stringify(value, (_, v) =>
      typeof v === 'bigint' ? (v <= Number.MAX_SAFE_INTEGER ? Number(v) : v.toString()) : v,
    ),
  );
}
type BudgetOverview = Extract<
  ReturnType<ReturnType<typeof createTokenBudgetAdministration>['overview']>,
  { allowed: true }
>['value'];
export function createServiceReads(options: {
  readonly lifecycle: ReturnType<typeof createLifecycleService>;
  readonly storage: Storage;
  readonly retentionDays: number;
  readonly authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  readonly budget: ReturnType<typeof createTokenBudgetAdministration>;
  readonly ownerId: UserId;
  readonly group: (chatId: ChatId) => boolean;
}) {
  const { lifecycle, ownerId, authorization } = options;
  const diagnostics = createTraceDiagnostics(options);
  const snapshots = new Map<string, { expires: number; overview: BudgetOverview }>();
  return async (request: ReadRequest): Promise<ServiceReply> => {
    if (request.operation === 'paused_chats') {
      const limit = request.limit ?? 25;
      const rows = lifecycle
        .pausedConnections('vk', ownerId)
        .filter((row) => !request.after || row.chatId > request.after);
      return {
        ok: true,
        value: {
          chats: rows.slice(0, limit),
          next: rows.length > limit ? rows[limit - 1]!.chatId : null,
        },
      };
    }
    if (request.operation === 'usage_overview') {
      if (!authorization.checkInstallationOwner(ownerId, 'usage.read').allowed)
        return { ok: false, error: 'forbidden' };
      const now = Date.now();
      for (const [key, entry] of snapshots) if (entry.expires <= now) snapshots.delete(key);
      const [id, offset] = request.cursor?.split('/') ?? [randomUUID(), '0'];
      const start = Number(offset);
      const limit = request.limit ?? 25;
      let snapshot = snapshots.get(id!);
      if (!request.cursor) {
        const result = options.budget.overview(ownerId);
        if (!result.allowed) return { ok: false, error: 'forbidden' };
        snapshot = { expires: now + 300_000, overview: result.value };
        if (result.value.chats.length > limit) {
          if (snapshots.size >= 8) snapshots.delete(snapshots.keys().next().value!);
          snapshots.set(id!, snapshot);
        }
      }
      if (!snapshot || (request.cursor && start >= snapshot.overview.chats.length))
        return { ok: false, error: 'stale_request' };
      const { chats, period } = snapshot.overview;
      const rows = chats.slice(start, start + limit);
      if (
        request.cursor &&
        rows.some(
          (row) =>
            lifecycleBackend(options.storage).begin(row.chatId).expected.generation !==
            row.generation,
        )
      )
        return { ok: false, error: 'stale_request' };
      return {
        ok: true,
        value: {
          from: new Date(period.from).toISOString(),
          through: new Date(period.through).toISOString(),
          chats: jsonNumbers(rows),
          next: start + limit < chats.length ? id + '/' + (start + limit) : null,
        },
      };
    }
    if (request.operation === 'explain_reply') {
      if (!options.group(request.chatId)) return { ok: false, error: 'chat_not_found' };
      try {
        const scope = lifecycle.admissionScope(request.chatId);
        if (scope.generation !== request.generation) return { ok: false, error: 'chat_not_found' };
        const context = authorization.context({ scope, kind: 'owner', userId: ownerId });
        const answer = await diagnostics.explain(context);
        if (!answer.allowed) return { ok: false, error: 'forbidden' };
        const fresh = answer.value && (await diagnostics.explain(context, answer.value.jobId));
        if (fresh && !fresh.allowed) return { ok: false, error: 'forbidden' };
        return {
          ok: true,
          value: {
            text: fresh?.value?.text ?? 'В этой беседе нет доступной сводки доставленного ответа.',
          },
        };
      } catch (error) {
        if (
          error instanceof StorageError &&
          ['stale_scope', 'uncertain_connection'].includes(error.code)
        )
          return { ok: false, error: 'chat_not_found' };
        throw error;
      }
    }
    if (request.operation === 'owner_notices') {
      if (
        !options.authorization.checkInstallationOwner(options.ownerId, 'service.notices.read')
          .allowed
      )
        return { ok: false, error: 'forbidden' };
      return {
        ok: true,
        value: introductionStore(options.storage).ownerNotices(
          Date.now(),
          options.retentionDays,
          request.cursor,
          request.limit ?? 25,
        ),
      };
    }
    if (request.operation === 'list_chats') {
      if (
        !options.authorization.checkInstallationOwner(options.ownerId, 'service.chats.read').allowed
      )
        return { ok: false, error: 'forbidden' };
      const limit = request.limit ?? 25;
      const rows = lifecycleBackend(options.storage).ownerConnections(
        'vk',
        options.group,
        request.after ?? '',
        limit + 1,
      );
      return {
        ok: true,
        value: {
          chats: rows.slice(0, limit),
          next: rows.length > limit ? rows[limit - 1]!.chatId : null,
        },
      };
    }
    if (!options.group(request.chatId)) return { ok: false, error: 'chat_not_found' };
    const overview = options.budget.overview(options.ownerId);
    if (!overview.allowed) return { ok: false, error: 'forbidden' };
    const row = overview.value.chats.find(
      (chat) => chat.chatId === request.chatId && chat.generation === request.generation,
    );
    if (!row) return { ok: false, error: 'chat_not_found' };
    const budgets = jsonNumbers({
      total: row.total,
      summary: row.summary,
      initiative: row.initiative,
      profileUpdate: row.profileUpdate,
    });
    return {
      ok: true,
      value: {
        chatId: row.chatId,
        generation: row.generation,
        from: new Date(row.period.from).toISOString(),
        through: new Date(row.period.through).toISOString(),
        budgets,
      },
    };
  };
}

/** Только для приватного IPC, созданного родительским супервизором. */
export function bindProcessService(handle: ServiceHandler) {
  function receive(message: unknown) {
    respond(message).catch(() => {
      // Сам запрос уже обработан. Повторная отправка по оборванному IPC не поможет.
      process.emitWarning('bot_service_reply_unavailable');
    });
  }
  async function respond(message: unknown) {
    if (!serviceRecord(message) || typeof message.id !== 'string' || message.id.length > 64) return;
    const request =
      message.channel === 'operator'
        ? parseOperatorRequest(message.request)
        : parseServiceRequest(message.request);
    if (!request) return;
    const reply = await Promise.resolve()
      .then(() => handle(request))
      .catch(() => ({ ok: false, error: 'unavailable' }));
    if (process.connected) process.send?.({ id: message.id, reply }, () => {});
  }
  process.on('message', receive);
  return () => {
    process.off('message', receive);
  };
}
