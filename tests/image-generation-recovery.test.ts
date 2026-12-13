import { expect, test, vi } from 'vitest';
import type { GenerateImage } from '../src/contracts/image-generation';
import type { LlmResult } from '../src/llm/types';
import { answer, fixture, group, peer } from './helpers/application-response-fixture';

const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNcQAAAAASUVORK5CYII=';
const decision: LlmResult = {
  kind: 'tool_calls',
  calls: [{ name: 'generate_image', id: 'draw', arguments: '{"description":"Синяя лодка"}' }],
  text: null,
  usage: { input: 5, output: 3 },
};

test('после перезапуска VK подтверждает сохранённую квитанцию без новой оплаты', async () => {
  const generateImage = vi.fn<GenerateImage>().mockResolvedValue({
    kind: 'ready',
    photo: { mediaType: 'image/png', base64: image },
    outputTokens: 409,
  });
  const uploadReplyPhoto = vi.fn(async () => 'photo-' + group + '_44');
  const app = await fixture({ generateImage, uploadReplyPhoto, stopTimeoutMs: 100 });
  const held = app.holdReceipt((text) => text === 'Готов рисунок.');
  try {
    app.complete.mockImplementation(async (request) => {
      const output = request.messages.find((m) => m.role === 'tool');
      if (!output) return decision;
      return {
        ...answer,
        text: output.text?.includes('unknown')
          ? 'Не удалось подтвердить результат генерации.'
          : 'Готов рисунок.',
      };
    });
    const id = app.submit('[club314|Пенёк] Нарисуй синюю лодку');
    await held.entered;
    expect(
      app.db
        .prepare('SELECT count(*) FROM image_generation_requests WHERE receipt IS NOT NULL')
        .pluck()
        .get(),
    ).toBe(1);
    await app.restart(true, [], { retainReceipt: true });
    held.release();
    expect((await app.trace(id, 6500)).payload.publication.status).toBe('delivered');
    expect(app.complete).toHaveBeenCalledTimes(2);
    expect(generateImage).toHaveBeenCalledOnce();
    expect(uploadReplyPhoto).toHaveBeenCalledOnce();
    expect(
      app.sends.filter((sent) => sent.peer_id === peer && sent.attachments?.length),
    ).toHaveLength(1);
    expect(
      app.db.prepare('SELECT output_tokens FROM image_generation_attempts').pluck().get(),
    ).toBe(409);
  } finally {
    held.release();
    await app.close();
  }
}, 16_000);

test('неопределённый результат сохраняет расход без новой попытки и без ложного успеха', async () => {
  const generateImage = vi.fn<GenerateImage>().mockResolvedValue({ kind: 'unknown' });
  const uploadReplyPhoto = vi.fn(async () => 'photo-' + group + '_44');
  const app = await fixture({ generateImage, uploadReplyPhoto });
  try {
    app.complete.mockImplementation(async (request) => {
      const output = request.messages.find((m) => m.role === 'tool');
      if (!output) return decision;
      return {
        ...answer,
        text: output.text?.includes('unknown')
          ? 'Не удалось подтвердить результат генерации.'
          : 'Готов рисунок.',
      };
    });
    const id = app.submit('[club314|Пенёк] Нарисуй синюю лодку');
    expect((await app.trace(id, 6500)).payload.publication.status).toBe('delivered');
    expect(app.sends.at(-1)?.text).toContain('Не удалось подтвердить результат');
    expect(generateImage).toHaveBeenCalledOnce();
    expect(uploadReplyPhoto).not.toHaveBeenCalled();
    expect(
      app.db
        .prepare(
          "SELECT count(*) FROM image_generation_attempts WHERE state='attempted' AND job_id IS NULL",
        )
        .pluck()
        .get(),
    ).toBe(1);
  } finally {
    await app.close();
  }
});
