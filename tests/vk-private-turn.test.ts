import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';

test('мост возвращает объявленный файл из итогового ответа, когда квитанция Gateway содержит только текст', async () => {
  const moduleUrl = new URL('../ops/openclaw/private-bridge/turn.mjs', import.meta.url);
  const { turnProcessor } = await import(moduleUrl.href);
  const root = await mkdtemp(join(tmpdir(), 'vk-private-turn-'));
  const epoch = randomUUID();
  const cmid = 43;
  const item = { epoch, cmid, kind: 'message', text: 'Пришли файл' };
  const directory = join(root, '.vk-private', epoch, String(cmid));
  const file = join(directory, 'result.txt');
  const preview = 'Готово';
  const runtime = {
    run: vi.fn(async () => {
      await writeFile(file, 'проверка');
      await writeFile(join(directory, 'draft.txt'), 'черновик');
      return { runId: 'test-run' };
    }),
    waitForRun: async () => ({
      status: 'ok',
      terminalReply: { disposition: 'visible', text: preview },
    }),
    getSessionMessages: vi
      .fn(async () => ({
        messages: [
          { role: 'user', content: `[VK ${epoch}/${cmid}]\nПришли файл` },
          { role: 'assistant', stopReason: 'toolUse', content: 'MEDIA: draft.txt' },
          {
            role: 'assistant',
            stopReason: 'stop',
            content: [{ type: 'text', text: `Готово\nMEDIA: ${file}\nMEDIA: ${file}` }],
          },
        ],
      }))
      .mockResolvedValueOnce({ messages: [] }),
  };
  const processor = turnProcessor(root, root, runtime);
  try {
    await expect(processor.process(item, new AbortController().signal)).rejects.toThrow(
      'still_running',
    );
    const reply = await processor.process(item, new AbortController().signal);
    expect(reply).toEqual({
      text: preview,
      files: [
        {
          name: 'result.txt',
          type: 'text/plain',
          data: Buffer.from('проверка').toString('base64'),
        },
      ],
    });
    expect(await processor.process(item, new AbortController().signal)).toEqual(reply);
    expect(runtime.run).toHaveBeenCalledTimes(1);
  } finally {
    processor.close();
    await rm(root, { recursive: true, force: true });
  }
});

test.each(['run', 'waitForRun', 'getSessionMessages'] as const)(
  '600 секунд на весь ход, завис %s',
  async (phase) => {
    const path = new URL('../ops/openclaw/private-bridge/turn.mjs', import.meta.url);
    const { turnProcessor } = await import(path.href);
    const root = await mkdtemp(join(tmpdir(), 'vk-deadline-'));
    const item = { epoch: randomUUID(), cmid: 42, kind: 'message', text: 'только для владельца' };
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const pause = async (name: string) => {
      if (name === phase) {
        entered.resolve();
        await gate.promise;
      }
    };
    const runtime = {
      run: vi.fn(async () => {
        await pause('run');
        return { runId: 'first' };
      }),
      waitForRun: vi.fn(async () => {
        await pause('waitForRun');
        return { status: 'pending' };
      }),
      getSessionMessages: vi.fn(async () => {
        await pause('getSessionMessages');
        return {
          messages: [
            { role: 'user', content: '[VK ' + item.epoch + '/42]' },
            { role: 'assistant', content: 'Поздний итог' },
          ],
        };
      }),
    };
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
    let turns = turnProcessor(root, root, runtime);
    try {
      const signal = new AbortController().signal;
      const result = vi.fn();
      const pending = turns.process(item, signal).then(result);
      await entered.promise;
      await vi.advanceTimersByTimeAsync(599000);
      expect(result).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      await pending;
      const final = {
        text: 'Не удалось подтвердить результат. Повторно команду не запускал.',
        files: [],
      };
      expect(result).toHaveBeenCalledWith(final);
      turns.close();
      turns = turnProcessor(root, root, runtime);
      await vi.advanceTimersByTimeAsync(1000);
      gate.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(await turns.process(item, signal)).toEqual(final);
      expect(runtime.run).toHaveBeenCalledTimes(1);
      expect(
        await turns.process({ ...item, cmid: 43, acceptedAt: Date.now() - 600000 }, signal),
      ).toMatchObject({ text: expect.stringContaining('Не удалось начать') });
      expect(runtime.run).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      turns.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test('после перезапуска остаётся одна секунда и нет второго запуска', async () => {
  const path = new URL('../ops/openclaw/private-bridge/turn.mjs', import.meta.url);
  const { turnProcessor } = await import(path.href);
  const root = await mkdtemp(join(tmpdir(), 'vk-restart-'));
  const item = { epoch: randomUUID(), cmid: 49, kind: 'message', text: 'первый' };
  const ready = Promise.withResolvers<void>();
  const runtime = {
    run: vi.fn(async () => ({ runId: 'first' })),
    waitForRun: vi.fn(async () => {
      ready.resolve();
      return new Promise(() => {});
    }),
    getSessionMessages: vi.fn(),
  };
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  let turns = turnProcessor(root, root, runtime);
  try {
    const stop = new AbortController();
    const first = turns.process(item, stop.signal);
    await ready.promise;
    await vi.advanceTimersByTimeAsync(599000);
    stop.abort();
    await expect(first).rejects.toThrow();
    turns.close();
    turns = turnProcessor(root, root, runtime);
    const retry = turns.process(item, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await retry).toMatchObject({ text: expect.stringContaining('подтвердить') });
    expect(runtime.run).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
    turns.close();
    await rm(root, { recursive: true, force: true });
  }
});
