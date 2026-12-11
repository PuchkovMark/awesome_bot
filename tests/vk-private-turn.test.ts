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
