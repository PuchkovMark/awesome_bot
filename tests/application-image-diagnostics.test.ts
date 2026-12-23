import { expect, test, vi } from 'vitest';
import { openAiImageGenerator } from '../src/images/openai';
import { fixture, peer, until } from './helpers/application-response-fixture';

test.each([peer, 41])(
  'при HTTP 502 на рисунке в чате %i видны причина и одна попытка без фото',
  async (destination) => {
    const fetch = vi.fn<typeof globalThis.fetch>(
      async () => new Response('не записывать ответ сервера', { status: 502 }),
    );
    const upload = vi.fn(async () => 'photo-314_45');
    const app = await fixture({
      modelContextTokens: 64000,
      generateImage: openAiImageGenerator('private-token', fetch),
      uploadReplyPhoto: upload,
      maintainLease: true,
    });
    try {
      if (destination === 41) {
        const greeting = app.submit('Привет', 41, undefined, destination);
        await until(() => expect(app.sends.some((s) => s.peer_id === 41)).toBe(true));
        await app.trace(greeting, 8000, destination);
      }
      const request = app.submit(
        (destination === peer ? '[club314|Пенёк] ' : '') + '/нарисуй учебный маяк',
        41,
        undefined,
        destination,
      );
      const trace = await app.trace(request, 11000, destination);
      expect(trace.payload.media).toContainEqual({
        operation: 'image_result',
        outcome: 'unknown',
        source: 'answer',
        imageIssue: 'http',
        httpStatus: 502,
      });
      expect(trace.payload.media?.some((e) => e.operation === 'delivered_photo')).toBe(false);
      expect(JSON.stringify(trace.payload)).not.toMatch(/не записывать|private-token|учебный маяк/);
      expect(app.sends.at(-1)?.text).toContain('учитывается');
      expect(app.sends.at(-1)?.text).not.toMatch(/502|private-token|не записывать/);
      expect(
        app.db
          .prepare('SELECT state,input_tokens,output_tokens FROM image_generation_attempts')
          .all(),
      ).toEqual([{ state: 'attempted', input_tokens: null, output_tokens: null }]);
      // Вторая загрузка того же события после перезапуска должна остаться без побочных эффектов.
      await app.restart(true);
      app.replay(request, destination);
      await app.journaled(app.submit('контроль очереди', 42));
      const recovered = await app.trace(request, 11000, destination);
      expect(recovered.payload.media).toEqual(trace.payload.media);
      expect(app.db.prepare('SELECT count(*) FROM image_generation_attempts').pluck().get()).toBe(
        1,
      );
      expect(fetch).toHaveBeenCalledOnce();
      expect(upload).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
  28000,
);

test('при превышении объявленного размера видны только этап, предел и число байтов', async () => {
  const bytes = 7 * 1024 * 1024 + 1;
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () =>
      new Response('частное содержимое', { headers: { 'Content-Length': String(bytes) } }),
  );
  const upload = vi.fn(async () => 'photo-314_45');
  const app = await fixture({
    modelContextTokens: 64000,
    generateImage: openAiImageGenerator('private-token', fetch),
    uploadReplyPhoto: upload,
    maintainLease: true,
  });
  try {
    const id = app.submit('[club314|Пенёк] /нарисуй учебный маяк', 41, undefined, peer);
    const trace = await app.trace(id, 25000, peer);
    expect(trace.payload.media).toContainEqual({
      operation: 'image_result',
      outcome: 'unknown',
      source: 'answer',
      imageIssue: 'size',
      httpStatus: 200,
      imageSize: { stage: 'declared', bytes, limit: bytes - 1 },
    });
    expect(JSON.stringify(trace.payload)).not.toMatch(
      /частное содержимое|private-token|учебный маяк/,
    );
    expect(fetch).toHaveBeenCalledOnce();
    expect(upload).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
}, 60000);
