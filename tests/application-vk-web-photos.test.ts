import sharp from 'sharp';
import { expect, test, vi } from 'vitest';
import type { LlmResult } from '../src/llm/types';
import type { PresentationImage } from '../src/contracts/presentation-image';
import { webSearch } from '../src/web-search/search';
import { answer, fixture, mention, peer, until } from './helpers/application-response-fixture';

function call(name: string, id: string, args: object): LlmResult {
  return {
    kind: 'tool_calls',
    text: null,
    usage: { input: 5, output: 5 },
    calls: [{ id, name, arguments: JSON.stringify(args) }],
  };
}

test.each([
  [peer, false],
  [41, false],
  [peer, true],
  [41, true],
] as const)(
  'отправляет исходное фото и его источник, чат %i, прямая ссылка %s',
  async (destination, direct) => {
    const page = 'https://ru.wikipedia.org/wiki/Венера';
    const media = 'https://gallery.example/venus.png';
    const photo = await sharp({
      create: { width: 240, height: 200, channels: 3, background: '#d4ae72' },
    })
      .png()
      .toBuffer();
    const expected = await sharp(photo).jpeg({ quality: 88 }).toBuffer();
    const upload = vi.fn<(peer: number, image: PresentationImage) => Promise<string>>(
      async () => 'photo-314_7',
    );
    const search = vi.fn(async () => [
      { url: page, title: 'Не открывается', excerpt: '', imageUrl: media + '?bad' },
      { url: page, title: 'Венера', excerpt: '', imageUrl: media },
    ]);
    const app = await fixture({
      modelContextTokens: 32768,
      uploadReplyPhoto: upload,
      webSearch: webSearch({
        serper: search,
        tavily: vi.fn(),
        read: async (href) =>
          href === media
            ? { kind: 'ok', url: media, type: 'image/png', body: photo }
            : href.endsWith('?bad')
              ? { kind: 'ok', url: href, type: 'image/png', body: Buffer.from('broken') }
              : {
                  kind: 'ok',
                  url: new URL(page).href,
                  type: 'text/html',
                  body: Buffer.from('<meta property="og:image" content="/cover.png"><p>Венера</p>'),
                },
      }),
    });
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, 41);
        await until(() => expect(app.sends.some((row) => row.peer_id === 41)).toBe(true));
      }
      const code = direct
        ? 'return await callTool("open_web_page",{target:"' + media + '",kind:"image"});'
        : 'return (await callTool("web_search",{kind:"image",query:"Венера"})).results.length;';
      app.complete
        .mockResolvedValueOnce(
          call('find_tools', 'catalog', { query: direct ? 'open_web_page' : 'web_search' }),
        )
        .mockResolvedValueOnce(call('run_code', 'image', { finish: true, code }))
        .mockImplementationOnce(async (request) => {
          const data = JSON.parse(request.messages[0]?.text ?? '{}');
          if (!direct) expect(data.evidence).toEqual([1]);
          expect(request.system).toContain('[[photo:ref_...]]');
          expect(data.webResults[0]).toMatchObject({
            status: 'ok',
            kind: 'image',
            results: [{ kind: 'photo' }],
          });
          return {
            ...answer,
            text: 'Вот Венера. [[photo:' + data.webResults[0].results[0].ref + ']]',
          };
        });
      const question =
        (destination === peer ? mention + ' ' : '') +
        (direct ? 'Пришли фото по ссылке ' + media : 'Найди картинку Венеры в интернете');
      const id = app.submit(question, 41, undefined, destination);
      const trace = await app.trace(id, 8000, destination);
      expect(upload, trace.payload.resultKind).toHaveBeenCalledOnce();
      expect(upload.mock.calls[0]?.[1].base64).toBe(expected.toString('base64'));
      expect(app.sends.at(-1)).toMatchObject({
        peer_id: destination,
        text: 'Вот Венера.',
        attachments: [{ type: 'photo', photo: { owner_id: -314, id: 7 } }],
      });
      expect(search).toHaveBeenCalledTimes(direct ? 0 : 1);
      const source = direct ? media : new URL(page).href;
      app.submit(
        (destination === peer ? mention + ' ' : '') + 'Дай источник',
        41,
        undefined,
        destination,
      );
      await until(() => expect(app.sends.at(-1)?.text).toBe(source));
    } finally {
      await app.close();
    }
  },
  12000,
);
