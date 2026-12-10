import { dirname } from 'node:path';
import {
  parseOperatorRequest,
  isOperatorRequest,
  type OperatorRequest,
} from '../contracts/owner-operator';
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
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

async function removeStaleSocket(path: string) {
  const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!existing) return;
  if (!existing.isSocket()) throw new Error('service_path_occupied');
  const probe = connect(path);
  const [error] = await Promise.race([
    once(probe, 'connect').then(() => [undefined]),
    once(probe, 'error'),
  ])
    .catch((error: NodeJS.ErrnoException) => [error])
    .finally(() => probe.destroy());
  if (error?.code !== 'ECONNREFUSED') throw new Error('service_socket_in_use');
  const current = await lstat(path);
  if (current.ino !== existing.ino || current.dev !== existing.dev)
    throw new Error('service_socket_changed');
  await unlink(path);
}

export async function startBotSupervisor(options: {
  readonly socketPath: string;
  readonly operatorPath?: string;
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
  let restartMode: 'soft' | 'force' | undefined;
  let changing: Promise<ServiceReply> | undefined;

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

  async function call(request: BotServiceRequest): Promise<ServiceReply> {
    const target = instance;
    if (request.operation === 'restart' || request.operation === 'force_restart') {
      if (!target || !child || stopping) return unavailable;
      if (request.instance !== target)
        return { ok: true, value: { state: 'instance_changed', instance: target } };
      if (changing) return changing;
      const processToRestart = child;
      const action = async (): Promise<ServiceReply> => {
        if (request.operation === 'restart') {
          const prepared = await rpc(request);
          if (!prepared.ok) return prepared;
          if (!serviceRecord(prepared.value) || prepared.value.prepared !== true)
            return unavailable;
        }
        if (stopping || processToRestart !== child) return unavailable;
        restartMode = request.operation === 'restart' ? 'soft' : 'force';
        if (!processToRestart.kill(restartMode === 'force' ? 'SIGKILL' : 'SIGTERM')) {
          restartMode = undefined;
          return unavailable;
        }
        return { ok: true, value: { state: 'restarting', instance: target } };
      };
      changing = action().finally(() => {
        if (!restartMode) changing = undefined;
      });
      return changing;
    }
    const result = await rpc(request);
    if (request.operation === 'status') {
      const data =
        target === instance && result.ok && serviceRecord(result.value)
          ? result.value
          : {
              state: stopping ? 'stopping' : child ? 'unresponsive' : 'unavailable',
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
      async (req, res) => {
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
      },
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
  }
  function end(code: number) {
    for (const finish of pending.values()) finish(unavailable);
    const closing = servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeIdleConnections();
        }),
    );
    void Promise.all(closing).then(() => finished.resolve(code));
  }
  function spawn() {
    const current = options.spawnBot();
    child = current;
    instance = randomUUID();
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
      child = undefined;
      for (const finish of pending.values()) finish(unavailable);
      if (!stopping && restartMode === 'force') {
        restartMode = undefined;
        changing = undefined;
        try {
          spawn();
        } catch {
          end(1);
        }
      } else end(stopping || (restartMode === 'soft' && code === 0) ? 0 : code || 1);
    });
  }
  try {
    await listen(options.socketPath, false);
    if (options.operatorPath) await listen(options.operatorPath, true);
    spawn();
  } catch (error) {
    end(1);
    throw error;
  }
  function stop() {
    stopping = true;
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
    const supervisor = await startBotSupervisor({
      socketPath: serviceSocket,
      ...(process.env.BOT_OPERATOR_SOCKET && { operatorPath: process.env.BOT_OPERATOR_SOCKET }),
      revision: process.env.BOT_BUILD_REVISION ?? 'unknown',
      spawnBot: () =>
        fork(new URL('./cli.js', import.meta.url), ['start'], {
          stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
        }),
    });
    const stop = () => {
      void supervisor.stop();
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
