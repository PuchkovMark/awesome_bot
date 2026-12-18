import { superviseSearch } from './searxng-supervisor';
import { superviseBackups, type SupervisorBackup } from './backup-supervisor';
import { configuredBackup, backupWorker } from './backup-worker';
import { botAdminOptions, startAdminServer, type AdminOptions } from './bot-admin-session';
import { waitForBotReady } from './bot-restart';
import { botAdminGroup, type AdminControl } from '../contracts/bot-admin-session';
import { requestListener } from '../http/request-listener';
import { removeStaleSocket } from './unix-socket';
import { dirname } from 'node:path';
import {
  parseOperatorRequest,
  isOperatorRequest,
  type OperatorRequest,
} from '../contracts/owner-operator';
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, lstat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  parseServiceRequest,
  serviceRecord,
  serviceErrors,
  serviceSocket,
  type BotServiceRequest,
  type ServiceReply,
} from '../contracts/bot-service';

const unavailable = { ok: false, error: 'unavailable' } as const;
const invalid = { ok: false, error: 'invalid_request' } as const;
const maximumBody = 32 * 1024;

export async function startBotSupervisor(options: {
  readonly socketPath: string;
  readonly operatorPath?: string;
  readonly admin?: AdminOptions;
  readonly backup?: SupervisorBackup;
  readonly searchEnabled?: boolean;
  readonly spawnBot: () => ChildProcess;
  readonly revision?: string;
  readonly timeoutMs?: number;
}) {
  const timeoutMs = options.timeoutMs ?? 2500;
  const version = options.revision?.match(/^[a-zA-Z0-9._-]{1,64}$/u)?.[0] ?? 'unknown';
  const finished = Promise.withResolvers<number>();
  const pending = new Map<string, (result: ServiceReply) => void>();
  let child: ChildProcess | undefined;
  let instance: string | null = null;
  let stopping = false;
  let restartMode: 'stop' | 'restart' | 'force_restart' | undefined;
  let changing: Promise<ServiceReply> | undefined;
  let changingOperation: 'stop' | 'restart' | 'force_restart';
  let admin: Awaited<ReturnType<typeof startAdminServer>> | undefined;
  let backups: Awaited<ReturnType<typeof superviseBackups>> | undefined;
  let closingBackups: Promise<void> | undefined;
  let exited = Promise.withResolvers<void>();

  function rpc(request: BotServiceRequest | OperatorRequest): Promise<ServiceReply> {
    if (!child?.connected || stopping) return Promise.resolve(unavailable);
    if (pending.size >= 32) return Promise.resolve({ ok: false, error: 'busy' });
    const target = child;
    const id = randomUUID();
    return new Promise((resolve) => {
      function finish(result: ServiceReply) {
        if (!pending.delete(id)) return;
        clearTimeout(timer);
        resolve(result);
      }
      const timer = setTimeout(
        () => finish(unavailable),
        request.operation === 'restart' ? 40_000 : timeoutMs,
      );
      pending.set(id, finish);
      try {
        target.send(
          { id, request, ...(isOperatorRequest(request) && { channel: 'operator' }) },
          (error) => {
            if (error) finish(unavailable);
          },
        );
      } catch {
        finish(unavailable);
      }
    });
  }

  function change(
    operation: 'stop' | 'restart' | 'force_restart',
    target: string,
    signal?: AbortSignal,
  ): Promise<ServiceReply> {
    if (!instance || !child || stopping) return Promise.resolve(unavailable);
    if (target !== instance)
      return Promise.resolve({ ok: true, value: { state: 'instance_changed', instance } });
    // После отправки SIGTERM зависший процесс всё ещё можно заменить явной
    // командой force_restart. Пока подготовка не завершена, конфликт отклоняем.
    const forceAfterStop =
      operation === 'force_restart' && (restartMode === 'stop' || restartMode === 'restart');
    if (changing && !forceAfterStop)
      return operation === changingOperation && !signal
        ? changing
        : Promise.resolve({ ok: false, error: 'busy' });
    const current = child;
    async function prepare(): Promise<ServiceReply> {
      if (operation !== 'force_restart') {
        // Для остановки также дожидаемся сохранения страницы и завершения публикаций.
        const prepared = await rpc({ operation: 'restart', instance: target });
        if (!prepared.ok) return prepared;
        if (!serviceRecord(prepared.value) || prepared.value.prepared !== true) return unavailable;
      }
      if (signal?.aborted || stopping || current !== child) return unavailable;
      restartMode = operation;
      if (!current.kill(operation === 'force_restart' ? 'SIGKILL' : 'SIGTERM')) {
        restartMode = undefined;
        return unavailable;
      }
      return {
        ok: true,
        value: { state: operation === 'stop' ? 'stopping' : 'restarting', instance: target },
      };
    }
    changingOperation = operation;
    changing = prepare().finally(() => {
      if (!restartMode && current === child) changing = undefined;
    });
    return changing;
  }

  async function adminControl(request: AdminControl, signal: AbortSignal): Promise<ServiceReply> {
    if (stopping || signal.aborted) return unavailable;
    if (request.operation === 'status') return call(request);
    const timeoutMs = options.admin?.readyTimeoutMs ?? 45_000;
    if (request.operation === 'start') {
      if (child || changing || backups?.blocked()) return { ok: false, error: 'busy' };
      spawn();
    } else {
      if (request.instance !== instance) return { ok: false, error: 'stale_request' };
      const closed = exited.promise;
      const reply = await change(request.operation, request.instance, signal);
      if (!reply.ok) return reply;
      if (signal.aborted) return unavailable;
      const stop = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
      await Promise.race([closed, once(stop, 'abort')]);
      if (stop.aborted || stopping) return unavailable;
      if (request.operation === 'stop')
        return !child ? { ok: true, value: { state: 'stopped', instance: null } } : unavailable;
    }
    return waitForBotReady(instance, () => call({ operation: 'status' }), signal, timeoutMs);
  }

  async function call(request: BotServiceRequest): Promise<ServiceReply> {
    const target = instance;
    if (request.operation === 'restart' || request.operation === 'force_restart')
      return change(request.operation, request.instance);
    const result = await rpc(request);
    if (request.operation === 'status') {
      const data =
        target === instance && result.ok && serviceRecord(result.value)
          ? result.value
          : {
              state: stopping ? 'stopping' : child ? 'unresponsive' : 'stopped',
              vk: 'unknown',
              queue: null,
            };
      return { ok: true, value: { ...data, instance: target, version } };
    }
    return result;
  }

  function makeServer(operator: boolean) {
    return createServer(
      {
        requestTimeout: 5000,
        headersTimeout: 5000,
        maxHeaderSize: 2048,
        connectionsCheckingInterval: 1000,
      },
      requestListener(async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Connection', 'close');
        const send = (reply: ServiceReply) => {
          res.end(JSON.stringify(reply));
        };
        if (req.method !== 'POST' || req.url !== '/v1/call') {
          send(invalid);
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        try {
          for await (const chunk of req) {
            size += chunk.length;
            if (size > maximumBody) {
              send(invalid);
              return;
            }
            chunks.push(chunk);
          }
          const input: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (
            operator &&
            serviceRecord(input) &&
            input.operation === 'status' &&
            Object.keys(input).length === 1
          ) {
            send(await call({ operation: 'status' }));
            return;
          }
          if (operator) {
            const request = parseOperatorRequest(input);
            send(request ? await rpc(request) : invalid);
          } else {
            const request = parseServiceRequest(input);
            send(request ? await call(request) : invalid);
          }
        } catch {
          send(invalid);
        }
      }),
    );
  }
  const servers: ReturnType<typeof makeServer>[] = [];
  async function listen(path: string, operator: boolean) {
    if (operator) {
      const parent = await lstat(dirname(path));
      if (!parent.isDirectory() || (parent.mode & 0o077) !== 0 || parent.uid !== process.getuid?.())
        throw Error('operator_directory_permissions');
    }
    await removeStaleSocket(path);
    const server = makeServer(operator);
    server.maxConnections = operator ? 8 : 48;
    server.setTimeout(65_000, (socket) => socket.destroy());
    const listening = once(server, 'listening');
    server.listen(path);
    await listening;
    servers.push(server);
    await chmod(path, operator ? 0o600 : 0o660);
    if (
      !operator &&
      options.admin?.group === botAdminGroup &&
      (await lstat(path)).gid === botAdminGroup
    )
      throw Error('admin_group_shared');
  }
  let search: ReturnType<typeof superviseSearch>;
  let closingAdmin: Promise<void> | undefined;
  function end(code: number) {
    stopping = true;
    closingAdmin ??= admin?.close();
    closingBackups ??= backups?.close();
    for (const finish of pending.values()) finish(unavailable);
    const closing = servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeIdleConnections();
        }),
    );
    Promise.all([...closing, closingAdmin, closingBackups, search?.close()]).then(
      () => finished.resolve(code),
      () => finished.resolve(1),
    );
  }
  function spawn() {
    const current = options.spawnBot();
    child = current;
    exited = Promise.withResolvers<void>();
    instance = randomUUID();
    for (const stream of [current.stdout, current.stderr]) {
      if (stream) {
        admin?.observe(stream);
        stream.pipe(stream === current.stdout ? process.stdout : process.stderr, { end: false });
      }
    }
    current.on('message', (message: unknown) => {
      if (
        current !== child ||
        !serviceRecord(message) ||
        typeof message.id !== 'string' ||
        !serviceRecord(message.reply)
      )
        return;
      const reply = message.reply;
      if (reply.ok === true) pending.get(message.id)?.({ ok: true, value: reply.value });
      else if (reply.ok === false) {
        const error = serviceErrors.find((value) => value === reply.error) ?? 'unavailable';
        pending.get(message.id)?.({ ok: false, error });
      }
    });
    current.once('error', () => {
      if (!current.pid) end(1);
    });
    current.once('exit', (code) => {
      if (current !== child) return;
      const mode = restartMode;
      child = undefined;
      instance = null;
      restartMode = undefined;
      changing = undefined;
      exited.resolve();
      for (const finish of pending.values()) finish(unavailable);
      if (stopping) end(0);
      else if (!mode || (mode !== 'force_restart' && code !== 0)) end(code || 1);
      else if (mode !== 'stop') {
        try {
          spawn();
        } catch {
          end(1);
        }
      }
    });
  }
  try {
    await listen(options.socketPath, false);
    if (options.operatorPath) await listen(options.operatorPath, true);
    if (options.backup) {
      backups = await superviseBackups(options.backup, {
        stopped: () => !child && !changing && !stopping,
        async control(operation, signal) {
          if (operation === 'stop' && !instance) return { ok: true, outcome: 'stopped' };
          const reply = await adminControl(
            operation === 'stop' ? { operation, instance: instance! } : { operation },
            signal,
          );
          return reply.ok
            ? { ok: true, outcome: operation === 'stop' ? 'stopped' : 'started' }
            : { ok: false, outcome: reply.error };
        },
      });
    }
    if (options.admin) admin = await startAdminServer(options.admin, adminControl);
    if (!backups?.blocked()) spawn();
    search = superviseSearch({ enabled: options.searchEnabled === true });
  } catch (error) {
    end(1);
    throw error;
  }
  function stop() {
    if (stopping) return finished.promise;
    stopping = true;
    closingAdmin = admin?.close();
    closingBackups = backups?.close();
    if (child) child.kill('SIGTERM');
    else end(0);
    return finished.promise;
  }
  return { stop, done: finished.promise };
}

if (import.meta.main && process.argv[2] !== 'start') {
  const { runProcess } = await import('./cli');
  process.exitCode = await runProcess(process.argv.slice(2));
} else if (import.meta.main) {
  try {
    const schedule = process.env.BOT_BACKUP_SCHEDULE;
    let backup: SupervisorBackup | undefined;
    if (schedule) {
      if (schedule !== 'external' && schedule !== 'internal')
        throw Error('invalid_backup_schedule');
      const config = configuredBackup(process.env);
      const { restoreReviewPending } = await import('./database-access');
      backup = {
        enabled: schedule === 'internal',
        worker: backupWorker(config),
        pendingReview: () => restoreReviewPending(config.databasePath),
      };
    }
    const supervisor = await startBotSupervisor({
      ...(backup && { backup }),
      searchEnabled: process.env.WEB_SEARCH_ENABLED === '1',
      socketPath: serviceSocket,
      ...(process.env.BOT_ADMIN_ENABLED === '1' && { admin: botAdminOptions() }),
      ...(process.env.BOT_OPERATOR_SOCKET && { operatorPath: process.env.BOT_OPERATOR_SOCKET }),
      revision: process.env.BOT_BUILD_REVISION ?? 'unknown',
      spawnBot: () =>
        fork(new URL('./cli.js', import.meta.url), ['start'], {
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        }),
    });
    const stop = () => {
      supervisor.stop().catch(() => {
        process.exitCode = 1;
      });
    };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    process.exitCode = await supervisor.done;
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  } catch {
    process.stderr.write('{"event":"bot_service_unavailable"}\n');
    process.exitCode = 1;
  }
}
