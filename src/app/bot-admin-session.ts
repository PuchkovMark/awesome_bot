import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, lstat } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { dirname } from 'node:path';
import type { Readable } from 'node:stream';
import {
  botAdminGroup,
  botAdminSocket,
  parseAdminRequest,
  type AdminControl,
  type AdminRequest,
} from '../contracts/bot-admin-session';
import type { ServiceReply } from '../contracts/bot-service';
import { safeEvent } from '../logger/sanitize';
import { removeStaleSocket } from './unix-socket';

export interface AdminOptions {
  readonly socketPath: string;
  readonly directoryUid: number;
  readonly group: number;
  readonly terminal: () => ChildProcessWithoutNullStreams;
  readonly checkPeer: (socket: Socket) => Promise<boolean>;
  readonly readyTimeoutMs?: number;
}

export function botAdminOptions(): AdminOptions {
  return {
    socketPath: botAdminSocket,
    directoryUid: 0,
    group: botAdminGroup,
    async checkPeer(socket) {
      // Права тома не отличают UID оператора от собственного процесса бота.
      const verifier = spawn('/usr/local/bin/penek-admin-shell', ['--peer'], {
        env: {},
        stdio: ['ignore', 'ignore', 'ignore', socket],
        timeout: 2000,
      });
      const [code] = await once(verifier, 'exit');
      return code === 0;
    },
    terminal() {
      const database = process.env.DATABASE_PATH;
      if (!database || dirname(database) !== '/var/lib/penek/data')
        throw Error('invalid_admin_database');
      // Единственная точка входа. При отсутствии защиты не подменять её обычной оболочкой.
      return spawn('/usr/local/bin/penek-admin-shell', [], {
        detached: true,
        cwd: '/var/lib/penek/documents',
        env: {
          LANG: 'C.UTF-8',
          PATH: '/usr/bin:/bin',
          TERM: 'dumb',
          HOME: '/nonexistent',
          HISTFILE: '/dev/null',
          SQLITE_HISTORY: '/dev/null',
          DATABASE_PATH: database,
          PS1: 'penek$ ',
        },
      });
    },
  };
}

function audit(operation: AdminRequest['operation'], result: string) {
  const value = {
    event: 'bot_admin',
    time: new Date().toISOString(),
    target: 'bot',
    operation,
    result,
  };
  process.stdout.write(JSON.stringify(value) + '\n');
}

/** В кольцевой буфер попадают только известные структурированные события процесса. */
export function adminJournal() {
  const events: object[] = [];
  function observe(stream: Readable) {
    let rest = '';
    let overflow = false;
    stream.setEncoding('utf8');
    stream.on('data', (data: string) => {
      const lines = (rest + data).split('\n');
      rest = lines.pop()!;
      for (const line of lines) {
        if (!overflow && line.length <= 8192) {
          try {
            const event = safeEvent(JSON.parse(line));
            if (event) {
              events.push({ time: new Date().toISOString(), ...event });
              if (events.length > 100) events.shift();
            }
          } catch {
            // Нетекстовые данные и произвольный вывод не относятся к журналу событий.
          }
        }
        overflow = false;
      }
      if (rest.length > 8192) {
        rest = '';
        overflow = true;
      }
    });
  }
  return { observe, events };
}

type Control = (request: AdminControl, signal: AbortSignal) => Promise<ServiceReply>;

function session(socket: Socket, options: AdminOptions, logs: readonly object[], control: Control) {
  const controller = new AbortController();
  let nonce = randomUUID();
  let open = false;
  let waiting = false;
  let received = Buffer.alloc(0);
  let terminal: ChildProcessWithoutNullStreams | undefined;

  function revoke() {
    if (controller.signal.aborted) return;
    controller.abort();
    if (terminal?.pid) {
      try {
        // Запуск в собственной группе, выход из неё запрещён политикой терминала.
        process.kill(-terminal.pid, 'SIGKILL');
      } catch {
        // Оболочка уже закрылась.
      }
    }
    if (open) audit('close', 'closed');
  }
  function disconnect() {
    revoke();
    socket.destroy();
  }
  const deadline = setTimeout(disconnect, 60 * 60_000);
  socket.once('close', () => {
    clearTimeout(deadline);
    revoke();
  });
  socket.once('end', disconnect);
  socket.once('error', disconnect);
  socket.setTimeout(15_000, disconnect);
  socket.write(JSON.stringify({ nonce }) + '\n');

  function next(reply: ServiceReply) {
    waiting = false;
    nonce = randomUUID();
    socket.write(JSON.stringify({ nonce, reply }) + '\n');
  }

  async function attach() {
    socket.off('data', receive);
    terminal = options.terminal();
    terminal.once('error', disconnect);
    terminal.stdin.on('error', disconnect);
    terminal.stdout.on('error', disconnect);
    terminal.stderr.on('error', disconnect);
    terminal.once('exit', (code) => {
      audit('terminal', code === 0 ? 'closed' : 'interrupted');
      revoke();
    });
    terminal.once('close', () => socket.end());
    await once(terminal, 'spawn');
    if (controller.signal.aborted) return;
    audit('terminal', 'started');
    // После перехода к терминалу сокет несёт только его ввод и вывод. Обратного перехода нет.
    next({ ok: true, value: { state: 'terminal' } });
    socket.pipe(terminal.stdin);
    terminal.stdout.pipe(socket, { end: false });
    terminal.stderr.pipe(socket, { end: false });
  }

  async function execute(line: string) {
    const request = parseAdminRequest(JSON.parse(line), nonce);
    if (!request || (request.operation === 'open') === open) {
      disconnect();
      return;
    }
    const { operation } = request;
    if (operation === 'close') {
      disconnect();
      return;
    }
    if (operation === 'open') {
      open = true;
      socket.setTimeout(10 * 60_000);
    }
    if (operation === 'terminal') {
      await attach();
      return;
    }
    const reply =
      operation === 'logs'
        ? ({ ok: true, value: logs } as const)
        : await control(
            operation === 'open' ? { operation: 'status' } : request,
            controller.signal,
          );
    audit(operation, reply.ok ? 'ok' : reply.error);
    if (!controller.signal.aborted) next(reply);
  }

  function receive(data: Buffer) {
    if (waiting || received.length + data.length > 1024) {
      disconnect();
      return;
    }
    received = Buffer.concat([received, data]);
    const end = received.indexOf(10);
    if (end < 0) return;
    if (end !== received.length - 1) {
      disconnect();
      return;
    }
    waiting = true;
    const line = received.toString('utf8');
    received = Buffer.alloc(0);
    execute(line).catch(disconnect);
  }
  socket.on('data', receive);
  // Node приостанавливает чтение сокета при передаче fd в проверяющий процесс.
  socket.resume();
  return disconnect;
}

export async function startAdminServer(options: AdminOptions, control: Control) {
  const { socketPath, group, directoryUid } = options;
  const parent = await lstat(dirname(socketPath));
  if (
    !parent.isDirectory() ||
    (parent.mode & 0o7777) !== 0o2770 ||
    parent.uid !== directoryUid ||
    parent.gid !== group
  )
    throw Error('admin_directory_permissions');

  await removeStaleSocket(socketPath);
  const log = adminJournal();
  let disconnect: (() => void) | undefined;
  let active = false;
  const server = createServer((socket) => {
    if (!active) {
      socket.destroy();
      return;
    }
    const deny = () => socket.destroy();
    disconnect = deny;
    socket.once('error', deny);
    options
      .checkPeer(socket)
      .then((allowed) => {
        if (!allowed || !active || socket.destroyed || disconnect !== deny) {
          deny();
          return;
        }
        socket.off('error', deny);
        disconnect = session(socket, options, log.events, control);
      })
      .catch(deny);
  });
  server.maxConnections = 1;
  const listening = once(server, 'listening');
  server.listen(socketPath);
  await listening;
  try {
    await chmod(socketPath, 0o660);
    const socket = await lstat(socketPath);
    if (!socket.isSocket() || socket.gid !== group || socket.uid !== process.getuid?.())
      throw Error('admin_socket_permissions');
    active = true;
  } catch (error) {
    server.close();
    throw error;
  }
  return {
    observe: log.observe,
    close() {
      active = false;
      disconnect?.();
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
