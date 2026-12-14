import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer, type Socket } from 'node:net';
import type { BackupAction } from './database-backup';
import { backupLauncher, backupTimeoutMs, type BackupReply } from './backup-worker';

export type OperatorAction = BackupAction | 'stop' | 'start';
export const operatorActions: readonly OperatorAction[] = [
  'create',
  'status',
  'verify',
  'restore',
  'stop',
  'start',
];
// Абстрактное имя Linux находится в сетевом пространстве контейнера.
// Сокет не публикуется на томах и не обслуживает команды модели.
const address = '\0penek.backup.operator.v1';
const unavailable = { ok: false, outcome: 'operator_unavailable' };

async function trustedPeer(socket: Socket) {
  const verifier = spawn(backupLauncher, ['--peer'], {
    env: {},
    stdio: ['ignore', 'ignore', 'ignore', socket],
    timeout: 2000,
  });
  const [code] = await once(verifier, 'exit');
  return code === 0;
}

async function read(socket: Socket, limit: number) {
  let text = '';
  socket.setEncoding('utf8');
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    text += String(chunk);
    if (text.length > limit) throw Error('invalid_operator_message');
  }
  return text;
}

export async function startBackupOperator(
  run: (action: OperatorAction, peer?: Socket) => Promise<BackupReply>,
  options: { path?: string; check?: (socket: Socket) => Promise<boolean> } = {},
) {
  const clients = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    clients.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => clients.delete(socket));
    socket.setTimeout(5000, () => socket.destroy());
    async function serve() {
      if (!(await (options.check ?? trustedPeer)(socket))) {
        socket.end(JSON.stringify({ ok: false, outcome: 'operator_denied' }));
        return;
      }
      const action = (await read(socket, 32)) as OperatorAction;
      if (!operatorActions.includes(action)) {
        socket.end(JSON.stringify({ ok: false, outcome: 'invalid_action' }));
        return;
      }
      socket.setTimeout(backupTimeoutMs + 10_000);
      const reply = action === 'restore' ? await run(action, socket) : await run(action);
      socket.end(JSON.stringify(reply));
    }
    serve().catch(() => socket.destroy());
  });
  server.maxConnections = 8;
  server.listen(options.path ?? address);
  await once(server, 'listening');
  return () =>
    new Promise<void>((resolve) => {
      for (const socket of clients) socket.destroy();
      server.close(() => resolve());
    });
}

export async function callBackupOperator(
  action: OperatorAction,
  path = address,
): Promise<BackupReply> {
  const socket = connect(path);
  socket.setTimeout(backupTimeoutMs + 10_000, () => socket.destroy(Error('timeout')));
  try {
    await once(socket, 'connect');
    socket.end(action);
    return JSON.parse(await read(socket, 16_384)) as BackupReply;
  } catch {
    return unavailable;
  } finally {
    socket.destroy();
  }
}

if (import.meta.main) {
  const action = process.argv[2] as OperatorAction;
  const reply =
    process.argv.length === 3 && operatorActions.includes(action)
      ? await callBackupOperator(action)
      : { ok: false, outcome: 'invalid_action' };
  process.stdout.write(JSON.stringify(reply) + '\n');
  process.exitCode = reply.ok ? 0 : 1;
}
