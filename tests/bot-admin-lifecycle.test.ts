import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { serviceRecord, type ServiceReply } from '../src/contracts/bot-service';
import { adminClient } from './helpers/bot-admin';
import { supervisorFixture } from './helpers/bot-service';
import { until } from './helpers/application-response-fixture';

function identifier(reply: ServiceReply) {
  if (!reply.ok || !serviceRecord(reply.value) || typeof reply.value.instance !== 'string')
    throw Error('no_instance');
  return reply.value.instance;
}

function installation() {
  return supervisorFixture(170, false, undefined, {
    readyTimeoutMs: 2500,
    terminal() {
      throw Error('unexpected_terminal');
    },
  });
}

test('супервизор остаётся после stop, а start и рестарт ждут единственного нового получателя VK', async () => {
  const app = await installation();
  try {
    const client = await adminClient(app.adminPath);
    const first = identifier(await client.call('open'));
    await app.mode('busy');
    expect(await client.call('stop', first)).toEqual({ ok: false, error: 'busy' });
    expect(await client.call('start')).toEqual({ ok: false, error: 'busy' });
    await app.mode('ready');
    expect(await client.call('stop', first)).toEqual({
      ok: true,
      value: { state: 'stopped', instance: null },
    });
    expect(await app.call({ operation: 'status' })).toMatchObject({
      value: { state: 'stopped', instance: null },
    });
    expect(await app.call({ operation: 'restart', instance: first })).toEqual({
      ok: false,
      error: 'unavailable',
    });
    expect(await app.call({ operation: 'start' })).toEqual({ ok: false, error: 'invalid_request' });
    expect(app.children[0]!.exitCode).toBe(0);

    const start = client.call('start');
    await until(() => expect(app.children).toHaveLength(2));
    await app.booted[1];
    await app.mode('offline');
    expect(await Promise.race([start, delay(200, 'waiting')])).toBe('waiting');
    await app.mode('ready');
    const running = await start;
    expect(running).toMatchObject({ ok: true, value: { state: 'ready', vk: 'connected' } });
    const second = identifier(running);
    expect(second).not.toBe(first);
    expect(await client.call('stop', first)).toEqual({ ok: false, error: 'stale_request' });

    const restart = client.call('restart', second);
    await until(() => expect(app.children).toHaveLength(3));
    await app.booted[2];
    await app.mode('ready');
    const third = identifier(await restart);
    expect(third).not.toBe(second);
    expect(app.children[1]!.exitCode).toBe(0);
    app.children[2]!.kill('SIGSTOP');
    const force = client.call('force_restart', third);
    await until(() => expect(app.children).toHaveLength(4));
    await app.booted[3];
    await app.mode('ready');
    expect(identifier(await force)).not.toBe(third);
    expect(app.children[2]!.signalCode).toBe('SIGKILL');
    const disconnected = once(client.socket, 'close');
    expect(await app.supervisor.stop()).toBe(0);
    await disconnected;
    expect(app.children).toHaveLength(4);
  } finally {
    await app.close();
  }
});

test('обрыв во время ожидания очереди отзывает ожидающую команду, даже если бот ответил спустя время', async () => {
  const app = await installation();
  const prepared = Promise.withResolvers<ServiceReply>();
  try {
    const client = await adminClient(app.adminPath);
    const instance = identifier(await client.call('open'));
    const entered = Promise.withResolvers<void>();
    await app.attach((request) => {
      if (request.operation === 'restart') {
        entered.resolve();
        return prepared.promise;
      }
      return { ok: true, value: { state: 'running', vk: 'connected' } };
    });
    client.send({ operation: 'stop', instance });
    await entered.promise;
    expect(await app.call({ operation: 'restart', instance })).toEqual({
      ok: false,
      error: 'busy',
    });
    const close = once(client.socket, 'close');
    client.socket.destroy();
    await close;
    const replacement = await adminClient(app.adminPath);
    expect(identifier(await replacement.call('open'))).toBe(instance);
    prepared.resolve({ ok: true, value: { prepared: true } });
    await delay(90);
    expect(identifier(await replacement.call('status'))).toBe(instance);
    expect(app.children).toHaveLength(1);
  } finally {
    prepared.resolve({ ok: false, error: 'busy' });
    await app.close();
  }
});

test('после смены супервизора нет продолжения закрытого сеанса', async () => {
  const app = await installation();
  let oldNonce: string;
  try {
    const client = await adminClient(app.adminPath);
    oldNonce = client.firstNonce;
    const id = identifier(await client.call('open'));
    await app.mode('ready');
    expect(await client.call('stop', id)).toMatchObject({ value: { state: 'stopped' } });
    const closed = once(client.socket, 'close');
    await app.supervisor.stop();
    await closed;
  } finally {
    await app.close();
  }
  const next = await installation();
  try {
    const client = await adminClient(next.adminPath);
    expect(client.firstNonce).not.toBe(oldNonce);
    const closed = once(client.socket, 'close');
    client.send({ nonce: oldNonce, operation: 'open' });
    await closed;
    expect(next.children).toHaveLength(1);
  } finally {
    await next.close();
  }
});
