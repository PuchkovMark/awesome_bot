import sharp from 'sharp';
import { expect, test, vi } from 'vitest';
import type { LlmResult } from '../src/llm/types';
import { webSearch } from '../src/web-search/search';
import { answer, fixture, mention } from './helpers/application-response-fixture';

test('найденное фото загружается как вложение, источник сохраняется после квитанции', async () => {
  const url = 'https://gallery.example/saturn';
  const media = 'https://gallery.example/saturn.png';
  const photo = await sharp({
    create: { width: 400, height: 400, channels: 3, background: '#59595c' },
  })
    .png()
    .toBuffer();
  const upload = vi.fn(async () => 'photo-314_7');
  const app = await fixture({
    uploadReplyPhoto: upload,
    webSearch: webSearch({
      serper: async () => [{ url, title: 'Сатурн', excerpt: '', imageUrl: media }],
      tavily: vi.fn(),
      read: async (href) =>
        href === media
          ? { kind: 'ok', url: media, type: 'image/png', body: photo }
          : {
              kind: 'ok',
              url,
              type: 'text/html',
              body: Buffer.from(
                '<link rel="license" href="https://creativecommons.org/publicdomain/zero/1.0/"><meta property="og:image" content="' +
                  media +
                  '"><p>Снимок Сатурна.</p>',
              ),
            },
    }),
  });
  const call = (name: string, id: string, args: object): LlmResult => ({
    kind: 'tool_calls',
    text: null,
    usage: { input: 5, output: 5 },
    calls: [{ id, name, arguments: JSON.stringify(args) }],
  });
  try {
    app.complete
      .mockResolvedValueOnce(call('find_tools', 'catalog', { query: 'картинки в интернете' }))
      .mockResolvedValueOnce(
        call('run_code', 'image', {
          finish: true,
          code: 'return await callTool("web_search", {kind:"image",query:"Сатурн Кассини"});',
        }),
      )
      .mockImplementationOnce(async (request) => {
        const data = JSON.parse(request.messages[0]?.text ?? '{}');
        return { ...answer, text: 'Вот Сатурн. [[photo:' + data.evidence[0].results[0].ref + ']]' };
      });
    const id = app.submit(mention + ' Покажи настоящий снимок Сатурна');
    await app.trace(id);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(app.sends.at(-1)?.attachments).toContainEqual({
      type: 'photo',
      photo: { owner_id: -314, id: 7 },
    });
    expect(app.sends.at(-1)?.text).toBe('Вот Сатурн.');
    expect(app.db.prepare('SELECT url FROM web_answer_sources').pluck().all()).toEqual([url]);
  } finally {
    await app.close();
  }
});
