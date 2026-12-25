import { expect, test, vi } from 'vitest';
import { answer, fixture, group, peer, until } from './helpers/application-response-fixture';
import { memberGallery, drawingLifetime, confirmDrawing } from '../src/storage/drawing-archive';
import { memberStatistics } from '../src/storage/member-statistics';
import { metricsWindow } from '../src/core/chat-request-metrics';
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
test.each([
  [peer, 43, 41],
  [peer, peer, 41],
  [peer, 43, peer],
  [41, 41, 41],
])(
  'вчерашний рисунок в чате %i и автор повторной выдачи для читателя %i, автор %i',
  async (destination, reader, author) => {
    const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
    const uploadReplyPhoto = vi.fn(async () => 'photo-' + group + '_45');
    const code = destination === 41;
    const app = await fixture({
      generateImage,
      uploadReplyPhoto,
      maintainLease: true,
      ...(!code && { greetings: { members: [41, 43, peer] } }),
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
        author,
        undefined,
        destination,
      );
      const original = await app.trace(request, 20000, destination);
      expect(app.sends.at(-1)?.attachments).toHaveLength(1);
      const archive = () =>
        app.db.prepare('SELECT user_id,delivery,kind FROM drawing_archive').all();
      const user = `vk:${author}` as const;
      expect(archive()).toEqual([{ user_id: user, delivery: 'delivered', kind: 'drawing' }]);
      const now = Date.now();
      const window = metricsWindow('today', now);
      const gallery = (at: number) =>
        memberGallery(app.db, app.scope, 'vk:43', user, false, window.from, window.through, at);
      const events = () =>
        app.db
          .prepare("SELECT user_id,operation,outcome FROM member_events WHERE origin LIKE 'work:%'")
          .all();
      if (code) expect(events()).toEqual([]);
      else {
        const answerId = String(app.sends.at(-1)!.conversation_message_id);
        confirmDrawing(app.db, app.scope, original.messageId, answerId, now);
        expect(events()).toEqual([{ user_id: user, operation: 'drawing', outcome: 'delivered' }]);
        expect(gallery(now)).toMatchObject({
          count: 1,
          available: 1,
          items: [{ kind: 'drawing' }],
        });
        expect(memberStatistics(app.db, app.scope, user, window, now)?.actions).toContainEqual({
          operation: 'drawing',
          outcome: 'delivered',
          amount: 1,
        });
      }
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
      const show = app.submit(prefix + 'Покажи рисунки за вчера.', reader, undefined, destination);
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
      const who = app.submit(prefix + 'Кто заказал этот рисунок?', reader, response, destination);
      await app.trace(who, 20000, destination);
      expect(evidence()).toContain('author');
      expect(app.sends.at(-1)?.attachments).toBeUndefined();
      expect(generateImage).toHaveBeenCalledOnce();
      expect(archive()).toHaveLength(1);
      expect(events()).toHaveLength(code ? 0 : 1);
      if (!code)
        expect(gallery(now + drawingLifetime)).toMatchObject({ count: 1, available: 0, items: [] });
    } finally {
      await app.close();
    }
  },
  90000,
);
