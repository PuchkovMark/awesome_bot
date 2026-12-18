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
      stopTimeoutMs: 100,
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
    const receipt =
      destination === peer && !direct
        ? app.holdReceipt((text) => text === 'Вот Венера.')
        : undefined;
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, 41);
        await until(() => expect(app.sends.some((row) => row.peer_id === 41)).toBe(true));
      }
      const repeat = !direct && destination === 41;
      const code = direct
        ? (destination === peer ? '' : 'return ') +
          'await callTool("open_web_page",{target:"' +
          media +
          '",kind:"image"});'
        : repeat
          ? 'const refs=[]; for (const query of ["Венера","ВЕНЕРА","планета Венера"]) { const row=await callTool("web_search",{kind:"image",query}); refs.push(row.results[0].ref); } return refs;'
          : 'return (await callTool("web_search",{kind:"image",query:"Венера"})).results.length;';
      app.complete
        .mockResolvedValueOnce(
          call('find_tools', 'catalog', { query: direct ? 'open_web_page' : 'web_search' }),
        )
        .mockResolvedValueOnce(call('run_code', 'image', { finish: true, code }))
        .mockImplementationOnce(async (request) => {
          const data = JSON.parse(request.messages[0]?.text ?? '{}');
          const ref = data.webResults[0].results[0].ref;
          if (repeat) expect(data.evidence).toEqual([[ref, ref, ref]]);
          else if (!direct) expect(data.evidence).toEqual([1]);
          expect(request.system).toContain('[[photo:ref_...]]');
          expect(request.system).toContain('[[photo:' + ref + ']]');
          expect(data.webResults[0]).toMatchObject({
            status: 'ok',
            kind: 'image',
            results: [{ kind: 'photo' }],
          });
          return {
            ...answer,
            text:
              'Вот Венера. ' +
              ('[[photo:' + ref + ']]').repeat(repeat ? 3 : 1) +
              (destination === peer && !direct ? '\nИсточник: [[source:' + ref + ']]' : ''),
          };
        });
      const question =
        (destination === peer ? mention + ' ' : '') +
        (direct ? 'Пришли фото по ссылке ' + media : 'Найди картинку Венеры в интернете');
      const id = app.submit(question, 41, undefined, destination);
      if (receipt) {
        await receipt.entered;
        expect(app.db.prepare('SELECT count(*) FROM pending_web_photos').pluck().get()).toBe(1);
        expect(
          app.db
            .prepare('SELECT count(*) FROM web_photo_publications WHERE receipt IS NOT NULL')
            .pluck()
            .get(),
        ).toBe(1);
        await app.restart(true, [], { retainReceipt: true });
        receipt.release();
      }
      const trace = await app.trace(id, 8000, destination);
      expect(trace.payload.media).toContainEqual({
        operation: 'delivered_photo',
        outcome: 'ok',
        source: 'internet',
      });
      expect(
        app.db
          .prepare(
            "SELECT sum(count) FROM chat_operation_buckets WHERE grain='day' AND chat_id=? AND operation='delivered_photo' AND source='internet'",
          )
          .pluck()
          .get('vk:' + destination),
      ).toBe(1);
      expect(upload, trace.payload.resultKind ?? undefined).toHaveBeenCalledOnce();
      expect(upload.mock.calls[0]?.[1].base64).toBe(expected.toString('base64'));
      expect(app.sends.at(-1)).toMatchObject({
        peer_id: destination,
        text: 'Вот Венера.',
        attachments: [{ type: 'photo', photo: { owner_id: -314, id: 7 } }],
      });
      expect(search).toHaveBeenCalledTimes(direct ? 0 : repeat ? 2 : 1);
      const source = direct ? media : new URL(page).href;
      app.complete
        .mockResolvedValueOnce(call('find_tools', 'sources', { query: 'read_web_sources' }))
        .mockResolvedValueOnce(
          call('run_code', 'previous', {
            finish: true,
            code: 'return await callTool("read_web_sources", {});',
          }),
        )
        .mockImplementationOnce(async (req) => {
          const prior = JSON.parse(req.messages[0]?.text ?? '{}').evidence[0];
          expect(prior.status).toBe('ok');
          return { ...answer, text: '[[link:' + prior.results[0].ref + ']]' };
        });
      app.submit(
        (destination === peer ? mention + ' ' : '') + 'Дай источник',
        41,
        undefined,
        destination,
      );
      await until(() => expect(app.sends.at(-1)?.text).toBe(source));
      if (receipt) {
        app.complete
          .mockImplementationOnce(async () =>
            call('find_tools', 'lookup-status', { query: 'read_action_status' }),
          )
          .mockImplementationOnce(async () =>
            call('run_code', 'receipt-state', {
              code: 'return await callTool("read_action_status", {});',
            }),
          )
          .mockImplementationOnce(async (req) => {
            expect(req.messages.at(-1)?.text).toContain('delivered');
            return { ...answer, text: 'Фото уже у тебя.' };
          });
        const progress = app.submit(
          mention + ' что уже сделано и что осталось?',
          41,
          app.message(id),
        );
        expect((await app.trace(progress, 8000)).payload.publication.status).toBe('delivered');
        expect(app.sends.at(-1)?.text).toBe('Фото уже у тебя.');
        expect(search).toHaveBeenCalledOnce();
        expect(upload).toHaveBeenCalledOnce();
      }
    } finally {
      receipt?.release();
      await app.close();
    }
  },
  20000,
);

test.each([0, 2])(
  'основная модель выбирает чёткую Венеру под номером %i и VK получает этот файл',
  async (position) => {
    const { readFile } = await import('node:fs/promises');
    const venus = await readFile(new URL('./fixtures/web-image-search/venus.jpg', import.meta.url));
    const mars = await sharp(
      await readFile(new URL('./fixtures/web-image-search/mars.jpg', import.meta.url)),
    )
      .resize(640, 640)
      .jpeg()
      .toBuffer();
    const blurred = await sharp(venus).resize(45, 45).blur(3).jpeg().toBuffer();
    const images = [mars, blurred];
    images.splice(position, 0, venus);
    const root = 'https://pictures.example/';
    const rows = images.map((_, i) => ({
      url: root + i,
      imageUrl: root + i,
      title: 'Кадр',
      excerpt: '',
    }));
    const upload = vi.fn<(peer: number, photo: PresentationImage) => Promise<string>>(
      async () => 'photo-314_7',
    );
    const backup = vi.fn(async () => []);
    const app = await fixture({
      modelContextTokens: 32768,
      model: 'deepseek-v4.1-flash',
      uploadReplyPhoto: upload,
      webSearch: webSearch({
        serper: async () => rows,
        tavily: backup,
        read: async (url) => ({
          kind: 'ok',
          url,
          type: 'image/jpeg',
          body: images[Number(new URL(url).pathname.slice(1))]!,
        }),
      }),
    });
    try {
      app.complete
        .mockResolvedValueOnce(call('find_tools', 'catalog', { query: 'web_search' }))
        .mockResolvedValueOnce(
          call('run_code', 'search', {
            finish: true,
            code: 'return (await callTool("web_search",{kind:"image",query:"Венера"})).results.length;',
          }),
        )
        .mockImplementationOnce(async (request) => {
          const incoming = request.messages[0];
          if (incoming?.role !== 'user' || !incoming.image) throw Error('Нет обзора');
          const sheet = await sharp(Buffer.from(incoming.image.base64, 'base64')).metadata();
          expect(sheet).toMatchObject({ width: 720, height: 208 });
          expect(
            JSON.parse(incoming.text).images.map((item: { width: number }) => item.width),
          ).toEqual(
            await Promise.all(images.map(async (img) => (await sharp(img).metadata()).width)),
          );
          return { ...answer, text: String(position + 1) };
        })
        .mockImplementationOnce(async (request) => {
          const data = JSON.parse(request.messages[0]!.text!);
          expect(data.webResults[0].results).toHaveLength(1);
          return { ...answer, text: 'Венера [[photo:' + data.webResults[0].results[0].ref + ']]' };
        });
      const id = app.submit(mention + ' Найди снимок Венеры в интернете');
      const trace = await app.trace(id, 10000);
      expect(app.sends.at(-1)?.attachments, trace.payload.resultKind ?? undefined).toMatchObject([
        { type: 'photo' },
      ]);
      expect(backup).not.toHaveBeenCalled();
      expect(upload.mock.calls[0]?.[1].base64).toBe(
        (await sharp(venus).jpeg({ quality: 88 }).toBuffer()).toString('base64'),
      );
      // Выбор режима учитывается отдельно от четырёх шагов поиска и сверки фото.
      expect(app.complete).toHaveBeenCalledTimes(4);
      expect(trace.payload.summary?.attempts).toBe(5);
    } finally {
      await app.close();
    }
  },
  15000,
);
