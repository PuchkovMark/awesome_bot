import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmod, lstat, mkdtemp, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { expect, test } from 'vitest';
import { adminJournal, startAdminServer } from '../src/app/bot-admin-session';
import { adminClient } from './helpers/bot-admin';
import { socketCall, supervisorFixture } from './helpers/bot-service';

test('допуск к терминалу есть только на отдельном соединении после явного включения', async () => {
  const finished = Promise.withResolvers<void>();
  let launches = 0;
  const app = await supervisorFixture(200, true, undefined, {
    terminal: () => {
      launches++;
      const child = spawn(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], {
        detached: true,
        env: {},
      });
      child.once('exit', () => finished.resolve());
      return child;
    },
  });
  try {
    expect((await lstat(app.adminPath)).mode & 0o777).toBe(0o660);
    const denied = await adminClient(app.adminPath);
    const rejected = once(denied.socket, 'close');
    denied.send({ operation: 'terminal' });
    await rejected;
    expect(launches).toBe(0);
    const client = await adminClient(app.adminPath);
    expect(await client.call('open')).toMatchObject({ ok: true });
    const another = connect(app.adminPath);
    const closed = once(another, 'close');
    const received: string[] = [];
    another.on('data', (part: Buffer) => received.push(part.toString()));
    await closed;
    expect(received).toEqual([]);
    expect(await client.call('terminal')).toEqual({ ok: true, value: { state: 'terminal' } });
    const marker = 'private-echo';
    client.socket.write(marker + '\n');
    expect((await client.input.next()).value).toBe(marker);
    for (const operation of ['open', 'start', 'stop', 'logs', 'terminal']) {
      for (const path of [app.path, app.operatorPath])
        expect(await socketCall(path, { operation })).toEqual({
          ok: false,
          error: 'invalid_request',
        });
    }
    client.socket.destroy();
    await finished.promise;
    expect(launches).toBe(1);
    const next = await adminClient(app.adminPath);
    const refused = once(next.socket, 'close');
    next.send({ operation: 'logs' });
    await refused;
  } finally {
    await app.close();
  }
});

test('повтор, пропуск подтверждения, подмена команды, адреса или параметров закрывают соединение', async () => {
  const app = await supervisorFixture(200, false, undefined, {
    terminal() {
      throw Error('unexpected_terminal');
    },
  });
  try {
    for (const request of [
      { operation: 'open' },
      { operation: 'terminal', host: 'another' },
      { operation: 'terminal', command: 'test' },
      { operation: 'logs', path: 'test' },
      { operation: 'stop', instance: 'test' },
      { operation: 'start', target: 'another' },
      { operation: 'logs', padding: 'x'.repeat(1280) },
    ]) {
      const client = await adminClient(app.adminPath);
      await client.call('open');
      const closed = once(client.socket, 'close');
      client.send(request);
      await closed;
    }
    const client = await adminClient(app.adminPath);
    await client.call('open');
    const closed = once(client.socket, 'close');
    client.send({ operation: 'logs', nonce: client.firstNonce });
    await closed;
    expect(app.children).toHaveLength(1);
  } finally {
    await app.close();
  }
});

test('неподходящие права тома останавливают запуск до создания сокета', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'admin-session-'));
  try {
    const socketPath = join(dir, 'control.sock');
    await chmod(dir, 0o2775);
    await expect(
      startAdminServer(
        {
          socketPath,
          group: process.getgid!(),
          directoryUid: process.getuid!(),
          checkPeer: () => Promise.resolve(true),
          terminal() {
            throw Error('unexpected_terminal');
          },
        },
        async () => ({ ok: false, error: 'forbidden' }),
      ),
    ).rejects.toThrow('admin_directory_permissions');
    await expect(lstat(socketPath)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('журнал сохраняет только безопасные события процесса без секретов, имён и текста', () => {
  const log = adminJournal();
  const source = new PassThrough();
  log.observe(source);
  for (let i = 0; i < 105; i++) source.write('{"event":"config_loaded"}\n');
  source.write('{"event":"application_');
  source.write('ready","extra":"FAKE_TOKEN"}\n');
  source.write('FAKE_TOKEN\n{"event":"debug_message","text":"PRIVATE_TEXT"}\n');
  source.write('X'.repeat(9000));
  source.end('{"event":"application_stopped"}\n');
  expect(log.events).toHaveLength(100);
  expect(log.events.at(-1)).toMatchObject({ event: 'application_ready' });
  expect(JSON.stringify(log.events)).not.toMatch(/FAKE_TOKEN|PRIVATE_TEXT|extra/);
});

test('OpenClaw отказывается включать консоль из потока и запускать команды из текста', () => {
  const probe = spawnSync(process.execPath, ['ops/openclaw/admin-session.mjs'], {
    input: 'ВКЛЮЧИТЬ\nterminal\n',
    encoding: 'utf8',
    env: {},
  });
  expect(probe.status).toBe(1);
  expect(probe.stderr).toContain('penek-admin');
});
