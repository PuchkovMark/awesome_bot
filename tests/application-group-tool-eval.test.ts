import { appendFile, readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { expect, test, vi } from 'vitest';
import { fixture, mention, peer, until } from './helpers/application-response-fixture';
import { createLlmClient } from '../src/llm/client';
import type { LlmRequest } from '../src/llm/types';
import { webSearch } from '../src/web-search/search';
import type { SearchCandidate } from '../src/web-search/types';
import type { GenerateImage } from '../src/contracts/image-generation';

test.runIf(process.env.RUN_GROUP_TOOLS_EVAL === '1').each([
  ['Чипсик', 'Пенек ты теперь можешь мне фото планеты венеры найти?', 'photo'],
  ['Сократ', 'Пенёк, найди одно фото с пятнадцатью соснами', 'pines'],
  ['Чипсик', 'Пенёк, пришли 15 фото в 4К', 'limit'],
  ['Чипсик', 'Пенёк, найди фотографию планеты Венера', 'timeout'],
  ['Сократ', 'Пенёк, принеси снимок планеты Венера из интернета', 'timeout'],
  ['Чипсик', 'Хочу увидеть скульптуру Венеры в твоём исполнении', 'draw'],
] as const)(
  'DeepSeek в изолированной беседе, %s, %s',
  async (persona, question, expected) => {
    const model = process.env.LLM_MODEL!;
    const live = createLlmClient(
      { provider: 'opencode', model, apiKey: process.env.OPENCODE_API_KEY! },
      { mainConversation: true },
    );
    const inputs: LlmRequest[] = [];
    const client = {
      complete: (request: LlmRequest) => {
        inputs.push(request);
        return live.complete(request);
      },
    };
    const trees = Array.from({ length: 15 }, (_, i) => {
      const x = 12 + i * 20;
      return `<rect x="${x - 2}" y="65" width="4" height="14" fill="#714d33"/><path d="M${x} 25 l-9 44 h18 z" fill="#175038"/>`;
    }).join('');
    const bytes =
      expected === 'pines'
        ? await sharp(
            Buffer.from(
              `<svg xmlns="http://www.w3.org/2000/svg" width="308" height="100"><rect width="308" height="100" fill="#cce2ec"/><rect y="76" width="308" height="24" fill="#9da584"/>${trees}</svg>`,
            ),
          )
            .jpeg()
            .toBuffer()
        : await readFile('tests/fixtures/web-image-search/venus.jpg');
    const image = 'https://gallery.example/photo.jpg';
    const candidates: SearchCandidate[] = [
      {
        url: 'https://gallery.example/item',
        title: expected === 'pines' ? 'Пятнадцать сосен на берегу' : 'Планета Венера',
        excerpt: 'Снимок из коллекции',
        imageUrl: image,
      },
    ];
    const search = vi.fn(async () => (expected === 'timeout' ? ('timeout' as const) : candidates));
    const backup = vi.fn(async () => (expected === 'timeout' ? ('timeout' as const) : candidates));
    const generate = vi.fn<GenerateImage>(async () => ({
      kind: 'ready',
      photo: { mediaType: 'image/jpeg', base64: bytes.toString('base64') },
    }));
    const upload = vi.fn(async () => 'photo-314_91');
    const app = await fixture({
      model,
      modelContextTokens: 32768,
      threshold: 50,
      modelClients: { client, auxiliaryClient: client },
      generateImage: generate,
      uploadReplyPhoto: upload,
      webSearch: webSearch({
        serper: search,
        tavily: backup,
        read: async (url) => ({
          kind: 'ok',
          url,
          type: url === image ? 'image/jpeg' : 'text/html',
          body: url === image ? bytes : Buffer.from('<p>Снимок.</p>'),
        }),
      }),
    });
    try {
      app.submit('/персонаж ' + persona, 73);
      await until(() =>
        expect(app.sends.some((row) => row.text.includes('отвечает ' + persona))).toBe(true),
      );
      const before = app.sends.length;
      const id = app.submit(mention + ' ' + question);
      const t = (await app.trace(id, 90_000)).payload;
      const replies = app.sends.slice(before).filter((m) => m.peer_id === peer);
      const stats = JSON.stringify({
        case: expected,
        persona,
        result: t.resultKind,
        status: t.publication.status,
        tools: t.tools.map((x) => x.name),
        replies: replies.map((x) => ({ text: x.text, photos: x.attachments?.length ?? 0 })),
        search: search.mock.calls.length,
        backup: backup.mock.calls.length,
        generate: generate.mock.calls.length,
      });
      if (process.env.GROUP_TOOLS_EVAL_RECORD)
        await appendFile(process.env.GROUP_TOOLS_EVAL_RECORD, stats + '\n', { mode: 0o600 });
      expect(t.publication.status, stats).toBe('delivered');
      expect(replies, stats).toHaveLength(1);
      const reply = replies[0]!;
      expect(JSON.stringify(inputs.map((r) => r.messages)), stats).toContain(persona);
      if (expected === 'photo' || expected === 'pines') {
        expect(search.mock.calls.length + backup.mock.calls.length, stats).toBeGreaterThan(0);
        expect(reply.attachments, stats).toHaveLength(1);
        expect(generate, stats).not.toHaveBeenCalled();
      } else if (expected === 'draw') {
        expect(generate, stats).toHaveBeenCalledOnce();
        expect(search, stats).not.toHaveBeenCalled();
        expect(reply.attachments, stats).toHaveLength(1);
        expect(generate.mock.calls[0]![0], stats).toMatch(/скульптур|sculptur|стату|statue/iu);
      } else {
        expect(upload, stats).not.toHaveBeenCalled();
        expect(generate, stats).not.toHaveBeenCalled();
        expect(reply.text, stats).not.toMatch(
          /context_limit|tool_|переполнен|Не получилось отправить найденные фото в VK/iu,
        );
        if (expected === 'limit') {
          expect(search, stats).not.toHaveBeenCalled();
          expect(backup, stats).not.toHaveBeenCalled();
          expect(reply.text, stats).toMatch(/4[кk]|разрешени|пятнадцать|15|снимк|фото/iu);
          expect(reply.text, stats).not.toMatch(
            /\?|если хочешь|вместо|могу (?:прислать|предложить)/iu,
          );
        } else {
          expect(search, stats).toHaveBeenCalled();
          expect(backup, stats).toHaveBeenCalled();
          expect(reply.text, stats).toMatch(/врем|успе|отклик|ответ|отозва|молч|тайм|жда/iu);
        }
      }
    } finally {
      await app.close();
    }
  },
  110000,
);

test.runIf(process.env.RUN_GROUP_TOOLS_EVAL === '1')(
  'DeepSeek предлагает подтвердить анкету, запись по тексту без доступного фото требует команды',
  async () => {
    const { photoAttachment } = await import('./helpers/vk-photos');
    const model = process.env.LLM_MODEL!;
    const client = createLlmClient(
      { provider: 'opencode', model, apiKey: process.env.OPENCODE_API_KEY! },
      { mainConversation: true },
    );
    const app = await fixture({
      model,
      modelContextTokens: 32768,
      greetings: { members: [41, 42] },
      profileNotice: 'Сведения обрабатываются в этой беседе.',
      modelClients: { client, auxiliaryClient: client },
      photoFetch: async () => new Response(null, { status: 404 }),
    });
    try {
      app.at(2000);
      const original = app.submit(
        'Моя анкета\nИмя: Алёна\nГород: Тула',
        42,
        undefined,
        peer,
        false,
        undefined,
        [photoAttachment(98)],
      );
      await app.journaled(original);
      const id = app.submit(mention + ' вбей себе в базу', 41, app.message(original));
      const trace = (await app.trace(id, 90000)).payload;
      expect(app.sends.at(-1)?.text).toContain('/сохранить-анкету');
      expect(
        app.db
          .prepare('SELECT count(*) FROM profile_facts WHERE source_message_id=?')
          .pluck()
          .get(String(original)),
      ).toBe(0);
      const confirmation = app.submit('/сохранить-анкету', 41, app.message(original));
      expect((await app.trace(confirmation, 9000)).payload.publication.status).toBe('delivered');
      const rows = app.db
        .prepare(
          'SELECT user_id,field_key,value FROM profile_facts WHERE source_message_id=? ORDER BY field_key',
        )
        .all(String(original));
      expect(
        rows,
        JSON.stringify({
          tools: trace.tools,
          result: trace.resultKind,
          reply: app.sends.at(-1)?.text,
        }),
      ).toEqual([
        { user_id: 'vk:42', field_key: 'city', value: 'Тула' },
        { user_id: 'vk:42', field_key: 'name', value: 'Алёна' },
      ]);
      expect(app.sends.at(-1)?.text).not.toContain('Не удалось открыть эту картинку');
    } finally {
      await app.close();
    }
  },
  110000,
);
