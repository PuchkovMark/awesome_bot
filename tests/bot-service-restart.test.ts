import { fork } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { botRestartDrain, startServiceQueue } from '../src/app/bot-restart';
import { QueueError } from '../src/core/chat-queue/errors';
import { supervisorFixture } from './helpers/bot-service';
import { answer, fixture, mention, peer, until } from './helpers/application-response-fixture';
import { pollMessage, vkPollPages } from './helpers/vk-poll-pages';
import type { ServiceHandler } from '../src/contracts/bot-service';
import type { LlmResult } from '../src/llm/types';

test('супервизируемое приложение ожидает действующую аренду перед запуском Long Poll', async () => {
  let attempts = 0;
  const queue = {
    async start() {
      if (++attempts === 1) throw new QueueError('owned');
    },
  };
  await startServiceQueue(queue, new AbortController().signal);
  expect(attempts).toBe(2);
  await expect(
    startServiceQueue(
      {
        async start() {
          throw new QueueError('stopped');
        },
      },
      new AbortController().signal,
    ),
  ).rejects.toMatchObject({ code: 'stopped' });
});

test('после потери подтверждения следующая занятая попытка возобновляет приём', async () => {
  const controller = new AbortController();
  let idle = true;
  const drain = botRestartDrain(controller.signal, () => idle, 50);
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    expect(await drain.prepare()).toEqual({ ok: true, value: { prepared: true } });
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    idle = false;
    expect(await drain.prepare()).toEqual({ ok: false, error: 'busy' });
    const leave = await Promise.race([drain.enterPage(), delay(200)]);
    expect(typeof leave).toBe('function');
    leave?.();
  } finally {
    controller.abort();
    vi.useRealTimers();
  }
});

test.each([false, true])(
  'мягкая подготовка при активном ответе, истечение срока %s',
  async (timeout) => {
    let handle: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
    const feed = vkPollPages();
    const app = await fixture({
      transport: feed.transport,
      restartPreparationMs: timeout ? 120 : 2200,
      bindService: (fn) => {
        handle = fn;
        return () => {};
      },
    });
    const receipt = timeout ? undefined : app.holdReceipt((text) => text === answer.text);
    const model = Promise.withResolvers<LlmResult>();
    try {
      app.complete.mockImplementationOnce(() => model.promise);
      feed.add(pollMessage(peer, 811, mention));
      await until(() => expect(app.complete).toHaveBeenCalledOnce());
      const prepare = handle({
        operation: 'restart',
        instance: '00000000-0000-4000-8000-000000000001',
      });
      feed.add(pollMessage(peer, 820, mention));
      if (timeout) {
        expect(await prepare).toEqual({ ok: false, error: 'busy' });
        model.resolve(answer);
      } else {
        await delay(35);
        expect(
          app.db
            .prepare("SELECT count(*) FROM messages WHERE platform_message_id='820'")
            .pluck()
            .get(),
        ).toBe(0);
        model.resolve(answer);
        await receipt!.entered;
        expect(
          await Promise.race([
            Promise.resolve(prepare).then(() => 'premature'),
            delay(65).then(() => 'waiting'),
          ]),
        ).toBe('waiting');
        receipt!.release();
        expect(await prepare).toEqual({ ok: true, value: { prepared: true } });
        expect(app.db.prepare('SELECT position FROM poll_checkpoints').pluck().get()).toBe('1');
        await app.restart();
      }
      await app.published(811);
      await app.published(820);
      for (const id of [811, 820])
        expect(
          app.sends.filter((s) => s.reply_message?.conversation_message_id === id),
        ).toHaveLength(1);
    } finally {
      receipt?.release();
      model.resolve(answer);
      await app.close();
    }
  },
);

test('явная команда заменяет только указанный зависший процесс и выдерживает повтор после потери ответа', async () => {
  const app = await supervisorFixture();
  const neighbor = fork(new URL('./fixtures/service-child.mjs', import.meta.url), [], {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  try {
    const previous = (await app.call({ operation: 'status' })).value as { instance: string };
    const command = { operation: 'force_restart', instance: previous.instance };
    expect(await app.call({ ...command, pid: neighbor.pid })).toEqual({
      ok: false,
      error: 'invalid_request',
    });
    app.children[0]!.kill('SIGSTOP');
    const lost = request({ socketPath: app.path, path: '/v1/call', method: 'POST' }, (res) =>
      res.destroy(),
    );
    lost.on('error', () => {});
    lost.end(JSON.stringify(command));
    await Promise.all([app.call(command), app.call(command)]);
    await until(() => expect(app.children).toHaveLength(2));
    await app.booted[1];
    expect(app.children[0]!.signalCode).toBe('SIGKILL');
    await app.mode('ready');
    const current = (await app.call({ operation: 'status' })).value as { instance: string };
    expect(current.instance).not.toBe(previous.instance);
    expect(await app.call(command)).toEqual({
      ok: true,
      value: { state: 'instance_changed', instance: current.instance },
    });
    expect(app.children).toHaveLength(2);
    expect(neighbor.exitCode).toBeNull();
    process.kill(neighbor.pid!, 0);
  } finally {
    const exit = once(neighbor, 'exit');
    neighbor.kill();
    await exit;
    await app.close();
  }
});

test('супервизор меняет только процесс после мягкой остановки и сохраняет его при занятости', async () => {
  const app = await supervisorFixture();
  try {
    const id = ((await app.call({ operation: 'status' })).value as { instance: string }).instance;
    const restart = { operation: 'restart', instance: id };
    await app.mode('busy');
    expect(await app.call(restart)).toEqual({ ok: false, error: 'busy' });
    await app.mode('ready');
    expect(await app.call(restart)).toEqual({
      ok: true,
      value: { state: 'restarting', instance: id },
    });
    await until(() => expect(app.children).toHaveLength(2));
    await app.booted[1];
    expect(app.children[0]!.exitCode).toBe(0);
    await app.mode('ready');
    expect(await app.call({ operation: 'status' })).toMatchObject({
      ok: true,
      value: { state: 'running', vk: 'connected', instance: expect.not.stringMatching(id) },
    });
  } finally {
    await app.close();
  }
});

test('принудительная команда доступна и при зависании после SIGTERM', async () => {
  const app = await supervisorFixture();
  try {
    await app.mode('stuck_shutdown');
    const { instance } = (await app.call({ operation: 'status' })).value as { instance: string };
    expect(await app.call({ operation: 'restart', instance })).toMatchObject({
      value: { state: 'restarting' },
    });
    expect(await app.call({ operation: 'force_restart', instance })).toMatchObject({
      value: { state: 'restarting' },
    });
    await until(() => expect(app.children).toHaveLength(2));
    expect(app.children[0]!.signalCode).toBe('SIGKILL');
  } finally {
    if (app.children.length === 1) app.children[0]!.kill('SIGKILL');
    await app.close();
  }
});
