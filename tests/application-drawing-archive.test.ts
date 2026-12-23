import { expect, test, vi } from 'vitest';
import { answer, fixture, group, peer, until } from './helpers/application-response-fixture';
import type { GenerateImage } from '../src/contracts/image-generation';
import type { LlmResult } from '../src/llm/types';
const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNcQAAAAASUVORK5CYII=';
const ready = { kind: 'ready', photo: { mediaType: 'image/png', base64: image } } as const;
function call(name: string, args: object): LlmResult {
  return {
    kind: 'tool_calls',
    text: null,
    usage: answer.usage,
    calls: [{ id: 'call_' + name, name, arguments: JSON.stringify(args) }],
  };
}
test.each([peer, 41])(
  'показ вчерашнего результата и автор повторной выдачи в чате %i',
  async (destination) => {
    const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
    const uploadReplyPhoto = vi.fn(async () => 'photo-' + group + '_45');
    const code = destination === 41;
    const app = await fixture({
      generateImage,
      uploadReplyPhoto,
      maintainLease: true,
      ...(!code && { greetings: { members: [41, 43] } }),
      toolMode: code ? 'code' : 'standard',
      modelContextTokens: 64000,
    });
    const prefix = code ? '' : '[club314|Пенёк] ';
    try {
      if (code) {
        const hello = app.submit('Привет', 41, undefined, 41);
        await until(() => expect(app.sends.some((s) => s.peer_id === 41)).toBe(true));
        await app.trace(hello, 15000, 41);
      }
      app.at(6000);
      const request = app.submit(
        prefix + '/нарисуй синюю лодку у пристани',
        41,
        undefined,
        destination,
      );
      await app.trace(request, 20000, destination);
      expect(app.sends.at(-1)?.attachments).toHaveLength(1);
      const archive = () =>
        app.db.prepare('SELECT user_id,delivery,kind FROM drawing_archive').all();
      expect(archive()).toEqual([{ user_id: 'vk:41', delivery: 'delivered', kind: 'drawing' }]);
      const ask = (args: object) => {
        if (code)
          app.complete.mockResolvedValueOnce(call('find_tools', { query: 'drawing_archive' }));
        app.complete
          .mockResolvedValueOnce(
            code
              ? call('run_code', {
                  code: 'return await callTool("drawing_archive",' + JSON.stringify(args) + ');',
                  finish: true,
                })
              : call('drawing_archive', args),
          )
          .mockResolvedValueOnce({ ...answer, text: 'Посмотри на результат.' });
      };
      app.at(86406000);
      ask({ view: 'show', period: 'yesterday' });
      const show = app.submit(
        prefix + 'Покажи рисунки за вчера.',
        code ? 41 : 43,
        undefined,
        destination,
      );
      const report = await app.trace(show, 20000, destination);
      const response = app.sends.at(-1)!;
      const evidence = () => app.complete.mock.calls.at(-1)?.[0].messages.at(-1)?.text ?? '';
      expect(evidence(), JSON.stringify(report.payload.tools)).toContain('"available"');
      expect(evidence()).not.toContain('синюю лодку');
      expect(evidence()).not.toContain(image);
      expect(response.attachments).toHaveLength(1);
      expect(uploadReplyPhoto).toHaveBeenCalledTimes(2);
      expect(app.db.prepare('SELECT count(*) FROM drawing_publications').pluck().get()).toBe(2);
      app.at(86450000);
      ask({ view: 'author' });
      const who = app.submit(
        prefix + 'Кто заказал этот рисунок?',
        code ? 41 : 43,
        response,
        destination,
      );
      await app.trace(who, 20000, destination);
      expect(evidence()).toContain('author');
      expect(app.sends.at(-1)?.attachments).toBeUndefined();
      expect(generateImage).toHaveBeenCalledOnce();
      expect(archive()).toHaveLength(1);
    } finally {
      await app.close();
    }
  },
  90000,
);
