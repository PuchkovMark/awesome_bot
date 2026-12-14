import type { ServiceHandler, BotServiceRequest } from '../../src/contracts/bot-service';
import { fork } from 'node:child_process';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { once } from 'node:events';
import type { AdminOptions } from '../../src/app/bot-admin-session';
import { startBotSupervisor } from '../../src/app/bot-supervisor';

export function socketCall(path: string, body: unknown) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const req = request(
      { socketPath: path, path: '/v1/call', method: 'POST', agent: false },
      (res) => {
        res.setEncoding('utf8');
        let data = '';
        res.on('data', (chunk: string) => {
          data += chunk;
        });
        res.on('error', reject);
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

export async function supervisorFixture(
  timeoutMs = 400,
  operator = false,
  endpoints?: { public: string; private: string; revision: string },
  admin?: Pick<AdminOptions, 'terminal' | 'readyTimeoutMs'>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'vk-service-'));
  const path = endpoints?.public ?? join(dir, 'service.sock');
  const operatorPath = endpoints?.private ?? join(dir, 'operator.sock');
  const adminDir = admin ? await mkdtemp(join(dir, 'admin-')) : '';
  if (admin) await chmod(adminDir, 0o2770);
  const adminPath = join(adminDir, 'control.sock');
  const children: ReturnType<typeof fork>[] = [];
  const booted: Promise<unknown>[] = [];
  const supervisor = await startBotSupervisor({
    socketPath: path,
    ...(operator && { operatorPath }),
    ...(admin && {
      admin: {
        ...admin,
        socketPath: adminPath,
        group: process.getgid!(),
        directoryUid: process.getuid!(),
        checkPeer: (socket) => {
          socket.pause();
          return Promise.resolve(true);
        },
      },
    }),
    revision: endpoints?.revision ?? 'test-117',
    timeoutMs,
    spawnBot: () => {
      const child = fork(new URL('../fixtures/service-child.mjs', import.meta.url), [], {
        execArgv: [],
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });
      children.push(child);
      booted.push(once(child, 'message'));
      return child;
    },
  });
  await booted[0];
  async function mode(value: string) {
    const child = children.at(-1)!;
    const ack = once(child, 'message');
    child.send({ mode: value });
    await ack;
  }
  return {
    dir,
    path,
    operatorPath,
    adminPath,
    children,
    booted,
    mode,
    supervisor,
    async attach(handle: ServiceHandler) {
      await mode('proxy');
      children[0]!.on(
        'message',
        (message: { fromSupervisor?: { id: string; request: BotServiceRequest } }) => {
          const incoming = message.fromSupervisor;
          if (incoming)
            Promise.resolve()
              .then(() => handle(incoming.request))
              .then((reply) => {
                children[0]!.send({ fromApplication: { id: incoming.id, reply } });
              })
              .catch(() => {
                children[0]!.send({
                  fromApplication: { id: incoming.id, reply: { ok: false, error: 'unavailable' } },
                });
              });
        },
      );
    },
    call: (body: unknown) => socketCall(path, body),
    async close() {
      for (const child of children)
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGCONT');
      await supervisor.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
