import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { expect, test, vi } from 'vitest';
import type { GenerateImage } from '../src/contracts/image-generation';
import type { LlmClient, LlmResult } from '../src/llm/types';
import { existingWording } from './helpers/persona-replies';
import { answer, fixture, group, peer, until } from './helpers/application-response-fixture';
import { photoAttachment, photoResponse, testPhotoBytes } from './helpers/vk-photos';

const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNcQAAAAASUVORK5CYII=';
const ready = { kind: 'ready', photo: { mediaType: 'image/png', base64: image } } as const;
function draw(description: string): LlmResult {
  return {
    kind: 'tool_calls',
    calls: [{ id: 'paint', name: 'generate_image', arguments: JSON.stringify({ description }) }],
    text: null,
    usage: { input: 10, output: 7 },
  };
}
const confirmed = { ...answer, text: 'DRAW' };
const call = draw('Красная лодка ночью');
const photo = [{ type: 'photo', photo: { owner_id: -group, id: 45 } }];

test('прямой заказ без слеша даёт одно фото, потеря квитанции и повтор не создают дубль', async () => {
  const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
  const uploadReplyPhoto = vi.fn(async () => 'photo-' + group + '_45');
  const app = await fixture({ generateImage, uploadReplyPhoto });
  try {
    const other = app.submit('Артём, нарисуй лодку');
    await app.journaled(other);
    expect(generateImage).not.toHaveBeenCalled();
    app.complete.mockImplementationOnce(async (request) => {
      expect(request.tools?.map(({ name }) => name)).toEqual(
        expect.arrayContaining(['find_tools', 'generate_image']),
      );
      expect(request.tools?.map(({ name }) => name)).not.toContain('install_tool');
      return call;
    });
    app.complete.mockResolvedValueOnce(confirmed);
    app.failSend((caption) => (caption === 'Готов рисунок.' ? 'unknownAfterDelivery' : undefined));
    const requested = app.submit('Пенёк, нарисуй красную лодку ночью');
    expect((await app.trace(requested, 8000)).payload.publication.status).toBe('delivered');
    const sent = app.sends.find((row) => row.reply_message?.conversation_message_id === requested);
    expect(sent?.attachments).toEqual(photo);
    expect(app.complete).toHaveBeenCalledTimes(2);
    const check = app.complete.mock.calls[1]![0];
    expect(check.tools).toBeUndefined();
    expect(check.messages).toEqual([
      { role: 'user', text: JSON.stringify({ text: 'Пенёк, нарисуй красную лодку ночью' }) },
    ]);
    expect(check.maxOutputTokens).toBe(512);
    expect(app.sends.some((row) => row.text.includes('/нарисуй'))).toBe(false);
    expect(generateImage).toHaveBeenCalledWith(
      'Красная лодка ночью',
      '1024x1024',
      expect.any(AbortSignal),
    );
    app.replay(requested);
    await app.journaled(app.submit('спасибо'));
    expect(generateImage).toHaveBeenCalledOnce();
    expect(uploadReplyPhoto).toHaveBeenCalledOnce();
    expect(app.sends.filter((row) => row.attachments?.length)).toHaveLength(1);
    expect(
      app.db
        .prepare(
          'SELECT count(*) FROM image_generation_attempts WHERE photo IS NULL AND attempted_at IS NOT NULL',
        )
        .pluck()
        .get(),
    ).toBe(1);
  } finally {
    await app.close();
  }
}, 14_000);

test.each([
  'а можешь теперь нарисовать скульптуру венеры',
  'Пенёк, не мог бы ты, пожалуйста, создать изображение скульптуры Венеры?',
])(
  'участник отвечает на фото просьбой «%s»',
  async (requestText) => {
    const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
    const app = await fixture({
      toolMode: 'code',
      generateImage,
      uploadReplyPhoto: async () => 'photo-' + group + '_45',
      photoFetch: async () => photoResponse(),
    });
    try {
      const first = app.submit('[club314|Пенёк] /нарисуй Планета Венера');
      await app.trace(first);
      const parent = app.sends.at(-1)!;
      expect(parent.attachments).toEqual(photo);
      generateImage.mockClear();
      app.complete.mockImplementation(async (request) =>
        request.tools?.some(({ name }) => name === 'generate_image')
          ? draw('Скульптура Венеры')
          : request.system.startsWith('Проверь только намерение')
            ? confirmed
            : answer,
      );
      const id = app.submit(requestText, 41, parent);
      const trace = await app.trace(id, 8000);
      expect(trace.payload.route?.kind).toBe('reply');
      expect(generateImage).toHaveBeenCalledExactlyOnceWith(
        'Скульптура Венеры',
        '1024x1024',
        expect.any(AbortSignal),
      );
      expect(app.sends.filter((row) => row.reply_message?.conversation_message_id === id)).toEqual([
        expect.objectContaining({ attachments: photo }),
      ]);
    } finally {
      await app.close();
    }
  },
  15_000,
);

test('личка доставляет рисунок в личке, а отклонённая генерация освобождает место', async () => {
  const generateImage = vi
    .fn<GenerateImage>()
    .mockResolvedValueOnce({ kind: 'rejected' })
    .mockResolvedValue(ready);
  const app = await fixture({
    generateImage,
    uploadReplyPhoto: async () => 'photo-' + group + '_45',
  });
  try {
    const greeting = app.submit('Привет', 41, undefined, 41);
    await app.trace(greeting, 8000, 41);
    expect(app.introductions.some((s) => s.peer_id === 41)).toBe(true);
    const rejected = app.submit('/нарисуй лодку', 41, undefined, 41);
    expect((await app.trace(rejected, 7000, 41)).payload.publication.status).toBe('delivered');
    expect(app.sends.at(-1)?.text).toContain('Не получилось создать рисунок');
    expect(app.db.prepare('SELECT count(*) FROM image_generation_attempts').pluck().get()).toBe(0);
    const delivered = app.submit('/нарисуй красную лодку ночью', 41, undefined, 41);
    expect((await app.trace(delivered, 7000, 41)).payload.publication.status).toBe('delivered');
    expect(
      app.db
        .prepare(
          "SELECT operation,outcome FROM tool_activity WHERE operation IN ('image_attempt','image_result','delivered_photo') ORDER BY id",
        )
        .all(),
    ).toEqual([
      { operation: 'image_attempt', outcome: 'started' },
      { operation: 'image_result', outcome: 'failed' },
      { operation: 'image_attempt', outcome: 'started' },
      { operation: 'image_result', outcome: 'ready' },
      { operation: 'delivered_photo', outcome: 'ok' },
    ]);
    expect(app.sends.at(-1)).toMatchObject({ peer_id: 41, attachments: photo });
  } finally {
    await app.close();
  }
}, 15_000);

test('отказ VK при загрузке рисунка до отправки даёт объяснение', async () => {
  const generateImage = vi.fn<GenerateImage>().mockResolvedValue({ ...ready, httpStatus: 200 });
  let feedback = 0;
  const app = await fixture({
    model: 'deepseek-v4.1-flash',
    modelContextTokens: 1_000_000,
    generateImage,
    uploadReplyPhoto: async () => {
      throw new Error('Сбой VK');
    },
  });
  try {
    app.complete.mockImplementation(async (request) => {
      if (request.system.includes('Факт от харнеса')) {
        expect(request.system).toMatch(/рисунок|рисования/iu);
        expect(request.tools).toBeUndefined();
        expect(request.maxOutputTokens).toBe(384_000);
        if (++feedback === 1)
          return {
            kind: 'incomplete',
            text: 'Лодку нарисовал, ',
            usage: { input: 1200, output: 384_000 },
          };
        expect(request.messages.at(-1)?.text).toContain('Лодку нарисовал');
        return { ...answer, text: 'а сюда рисунок прикрепить не вышло.' };
      }
      return request.messages.some((m) => m.role === 'tool' && m.callId === 'paint')
        ? { ...answer, text: 'Вот лодка.' }
        : call;
    });
    const id = app.submit('[club314|Пенёк] /нарисуй красную лодку');
    const { payload } = await app.trace(id, 11000);
    expect(payload.publication.status).toBe('delivered');
    expect(payload.media).toContainEqual({
      operation: 'image_result',
      source: 'answer',
      outcome: 'ready',
      httpStatus: 200,
    });
    expect(payload.media).toContainEqual({
      operation: 'delivered_photo',
      source: 'generated',
      outcome: 'failed',
    });
    expect(
      app.db.prepare("SELECT outcome FROM member_events WHERE operation='drawing'").pluck().all(),
    ).toEqual(['failed']);
    expect(JSON.stringify(payload)).not.toContain('Сбой VK');
    expect(app.sends.at(-1)).toMatchObject({
      peer_id: peer,
      text: 'Лодку нарисовал, а сюда рисунок прикрепить не вышло.',
    });
    expect(app.sends.at(-1)?.attachments).toBeUndefined();
    expect(generateImage).toHaveBeenCalledOnce();
    expect(feedback).toBe(2);
  } finally {
    await app.close();
  }
}, 12_000);

test.runIf(process.env.RUN_IMAGE_ROUTE_MODEL === '1')(
  'DeepSeek распознаёт прямой заказ и вежливое продолжение в VK',
  async () => {
    const { createLlmClient } = await import('../src/llm/index');
    const { readFile } = await import('node:fs/promises');
    const apiKey = process.env.OPENCODE_API_KEY;
    const model = process.env.LLM_MODEL;
    const path = process.env.IMAGE_EVAL_FILE;
    if (!apiKey || !model || !path)
      throw new Error('Для оценки задайте ключ OpenCode Go, модель и путь к пробному JPEG.');
    const client = createLlmClient(
      { apiKey, model, provider: 'opencode' },
      { mainConversation: true },
    );
    const payload = (await readFile(path)).toString('base64');
    const generateImage = vi
      .fn<GenerateImage>()
      .mockResolvedValue({ kind: 'ready', photo: { mediaType: 'image/jpeg', base64: payload } });
    const app = await fixture({
      model,
      modelContextTokens: 32768,
      toolMode: 'code',
      modelClients: { client },
      generateImage,
      photoFetch: async () => photoResponse(),
      uploadReplyPhoto: async () => 'photo-' + group + '_45',
    });
    try {
      const id = app.submit('[club314|Пенёк] Нарисуй красную лодку на озере ночью');
      const firstTrace = (await app.trace(id, 90_000)).payload;
      expect(
        firstTrace.publication.status,
        JSON.stringify({
          result: firstTrace.resultKind,
          steps: firstTrace.summary,
          tools: firstTrace.tools,
          publication: firstTrace.publication,
        }),
      ).toBe('delivered');
      expect(app.sends.at(-1)?.attachments).toEqual(photo);
      expect(generateImage).toHaveBeenCalledOnce();
      const [description] = generateImage.mock.calls[0]!;
      expect(description).toMatch(/лодк|лодоч|boat/iu);
      expect(description).toMatch(/красн|red/iu);
      expect(description).toMatch(/оз[её]р|lake/iu);

      const followup = app.submit(
        'а можешь теперь нарисовать скульптуру венеры',
        41,
        app.sends.at(-1)!,
      );
      const followTrace = (await app.trace(followup, 90_000)).payload;
      expect(
        followTrace.publication.status,
        JSON.stringify({
          result: followTrace.resultKind,
          steps: followTrace.summary,
          tools: followTrace.tools,
        }),
      ).toBe('delivered');
      const sent = app.sends.filter(
        (row) => row.reply_message?.conversation_message_id === followup,
      );
      expect(sent).toEqual([expect.objectContaining({ attachments: photo })]);
      expect(generateImage).toHaveBeenCalledTimes(2);
      const [sculpture] = generateImage.mock.calls[1]!;
      expect(sculpture).toMatch(/скульптур|стату|изваян|sculpture|statue/iu);
      expect(sculpture).toMatch(/венер|venus/iu);
    } finally {
      await app.close();
    }
  },
  85_000,
);

test.each([
  'Не рисуй матриархат.',
  'Он сказал «/нарисуй маяк»',
  'Сгенерируй текст приглашения',
  'А можешь теперь создать текст приглашения?',
  'Ты вообще умеешь рисовать?',
  'А можешь подсказать, как нарисовать скульптуру Венеры?',
  'А можешь не рисовать скульптуру Венеры?',
  'Помнишь, я спрашивал «а можешь теперь нарисовать скульптуру венеры»?',
])('обращение «%s» не открывает платную генерацию изображений', async (text) => {
  const generateImage = vi.fn<GenerateImage>();
  const app = await fixture({
    generateImage,
    uploadReplyPhoto: async () => 'photo-' + group + '_45',
  });
  try {
    app.complete.mockResolvedValueOnce(call).mockResolvedValueOnce({ ...answer, text: 'NO' });
    const id = app.submit('[club314|Пенёк] ' + text);
    expect((await app.trace(id, 6500)).payload.publication.status).toBe('delivered');
    expect(generateImage).not.toHaveBeenCalled();
    expect(
      app.complete.mock.calls
        .flatMap(([request]) => request.tools ?? [])
        .some(({ name }) => name === 'generate_image'),
    ).toBe(true);
    expect(app.db.prepare('SELECT count(*) FROM image_generation_attempts').pluck().get()).toBe(0);
  } finally {
    await app.close();
  }
});

test.each([false, true])('отказ на весь заказ до скачивания, вложение=%s', async (attached) => {
  const generateImage = vi.fn<GenerateImage>();
  const documentFetch = vi.fn<typeof fetch>();
  const documentConverter = vi.fn<import('../src/documents/converter').DocumentConverter>();
  const app = await fixture({
    generateImage,
    documentFetch,
    documentConverter,
    uploadReplyPhoto: async () => 'photo-' + group + '_45',
    uploadDocument: async () => 'doc-' + group + '_46',
  });
  try {
    const refusal = 'За пятнадцать пейзажей в 4К одним альбомом не возьмусь.';
    app.complete.mockImplementation(async (request) => {
      expect(request.system).toContain('1024×1024');
      expect(request.system).toMatch(/без [^.]*альтернатив/iu);
      expect(request.messages.at(-1)?.text).toContain('15 пейзажей');
      return { kind: 'complete', text: refusal, usage: { input: 10, output: 10 } };
    });
    const id = app.submit(
      '[club314|Пенёк] Нарисуй 15 пейзажей в 4К и сделай один PDF',
      41,
      undefined,
      peer,
      false,
      undefined,
      attached
        ? [
            {
              type: 'doc',
              doc: {
                owner_id: 41,
                id: 21,
                ext: 'docx',
                title: 'Текст.docx',
                url: 'https://docs.vk.ru/21',
              },
            },
          ]
        : [],
    );
    await app.trace(id, 6500);
    expect(app.sends.at(-1)?.text).toBe(refusal);
    expect(app.sends.at(-1)?.attachments).toBeUndefined();
    expect(app.complete).toHaveBeenCalledOnce();
    expect(documentFetch).not.toHaveBeenCalled();
    expect(documentConverter).not.toHaveBeenCalled();
    expect(generateImage).not.toHaveBeenCalled();
    for (const table of ['document_processing_quota', 'image_generation_attempts'])
      expect(
        app.db
          .prepare('SELECT count(*) FROM ' + table)
          .pluck()
          .get(),
      ).toBe(0);
  } finally {
    await app.close();
  }
});

test.each([41, peer])(
  'пересылка не подтверждает платный заказ в чате %i',
  async (destination) => {
    const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
    const uploadDocument = vi.fn(async () => 'doc-' + group + '_45');
    const app = await fixture({
      generateImage,
      documentFetch: vi.fn(),
      uploadDocument,
      uploadReplyPhoto: async () => 'photo-' + group + '_45',
    });
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, 41);
        await until(() => expect(app.sends.some((row) => row.peer_id === 41)).toBe(true));
      }
      for (const command of ['/нарисуй маяк', '/презентация 1 Маяк']) {
        const previous = app.sends.length;
        app.submit(
          (destination === 41 ? '' : '[club314|Пенёк] ') + command,
          41,
          undefined,
          destination,
          'Слова другого участника',
        );
        await until(() =>
          expect(app.sends.slice(previous).some((row) => row.text.includes('без пересылки'))).toBe(
            true,
          ),
        );
      }
      expect(generateImage).not.toHaveBeenCalled();
      expect(uploadDocument).not.toHaveBeenCalled();
      expect(app.db.prepare('SELECT count(*) FROM image_generation_attempts').pluck().get()).toBe(
        0,
      );
    } finally {
      await app.close();
    }
  },
  16000,
);

test.each([peer, 41])(
  'одно слово «матриархат» достаточно для темы без команды, диалог %i',
  async (destination) => {
    const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
    const app = await fixture({ generateImage, uploadReplyPhoto: async () => 'photo-314_45' });
    try {
      if (destination === 41) {
        const first = app.submit('Привет', 41, undefined, 41);
        await until(() => expect(app.sends.some((m) => m.peer_id === 41)).toBe(true));
        await app.trace(first, 6000, 41);
      }
      const before = app.sends.length;
      app.complete
        .mockResolvedValueOnce(draw('Матриархат. Зал совета.'))
        .mockResolvedValueOnce(confirmed);
      const id = app.submit(
        destination === peer ? 'Пенёк, нарисуй матриархат' : 'Нарисуй матриархат',
        41,
        undefined,
        destination,
      );
      const trace = await app.trace(id, 8000, destination);
      expect(trace.payload.publication.status).toBe('delivered');
      expect(app.sends.slice(before)).toEqual([
        expect.objectContaining({ peer_id: destination, attachments: photo }),
      ]);
      expect(generateImage).toHaveBeenCalledExactlyOnceWith(
        'Матриархат. Зал совета.',
        '1024x1024',
        expect.any(AbortSignal),
      );
      expect(trace.payload.summary?.attempts).toBe(2);
      expect(trace.payload.summary?.usage.input).toMatchObject({ knownTokens: 11 });
    } finally {
      await app.close();
    }
  },
  15000,
);

test('Test Bot, ответ на фото Пенька правит выбранный снимок без старого сюжета и второй оплаты', async () => {
  const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
  const uploadReplyPhoto = vi.fn(async () => 'photo-314_45');
  const app = await fixture({
    model: 'deepseek-v4.1-flash',
    modelContextTokens: 1_000_000,
    threshold: 50,
    toolMode: 'code',
    generateImage,
    uploadReplyPhoto,
    stopTimeoutMs: 100,
    photoFetch: async (url) => photoResponse(String(url).includes('/45.png') ? 1 : 0),
  });
  const held = app.holdReceipt((text) => text === 'Готово, фото отредактировано.');
  try {
    await app.trace(app.submit('[club314|Пенёк] /нарисуй старый сюжет'), 8000);
    const parent = app.message(app.sends.at(-1)!.conversation_message_id);
    // При чтении из VK у уже отправленного вложения есть также размеры.
    const original = photoAttachment(45);
    original.photo.owner_id = -group;
    Object.assign(parent, { attachments: [original] });
    await app.journaled(
      app.submit('потом другой снимок', 42, undefined, peer, false, undefined, [
        photoAttachment(6),
      ]),
    );
    app.at(12000);
    generateImage.mockClear();
    uploadReplyPhoto.mockClear();
    app.complete
      .mockResolvedValueOnce(draw('Старый сюжет про матриархат, неоновая комната'))
      .mockResolvedValueOnce({ ...answer, text: 'EDIT' });
    const text = 'добавь фотке улетности';
    const id = app.submit(text, 41, parent);
    await vi.waitFor(() => expect(generateImage).toHaveBeenCalledOnce(), { timeout: 6500 });
    expect(generateImage).toHaveBeenCalledExactlyOnceWith(
      text,
      '1024x1024',
      expect.any(AbortSignal),
      { mediaType: 'image/png', base64: testPhotoBytes[1] },
    );
    const request = app.complete.mock.calls.at(-1)![0];
    expect(request.messages).toEqual([{ role: 'user', text: JSON.stringify({ text }) }]);
    expect(request.tools).toBeUndefined();
    await held.entered;
    await app.restart(true, [], { retainReceipt: true });
    held.release();
    expect((await app.trace(id, 9500)).payload.publication.status).toBe('delivered');
    app.replay(id);
    await app.journaled(app.submit('спасибо'));
    expect(generateImage).toHaveBeenCalledOnce();
    expect(uploadReplyPhoto).toHaveBeenCalledOnce();
    expect(app.sends.filter((m) => m.reply_message?.conversation_message_id === id)).toEqual([
      expect.objectContaining({ attachments: photo }),
    ]);
  } finally {
    held.release();
    await app.close();
  }
}, 25000);

test.each(['attached', 'two', 'repeat', 'lost', 'withdrawn', 'uncertain', 'ask', 'unknownWelcome'])(
  'прямой запрос на правку, источник %s',
  async (situation) => {
    const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
    const ask = 'Что изобразить на рисунке?';
    const photoQuestion = 'Выберешь одно фото для правки?';
    const app = await fixture({
      async personaReplies(input) {
        const text =
          input.kind === 'drawingAsk'
            ? ask
            : input.kind === 'drawingPhoto'
              ? photoQuestion
              : input.text;
        return existingWording({ ...input, text });
      },
      model: 'deepseek-v4.1-flash',
      modelContextTokens: 1_000_000,
      threshold: 50,
      generateImage,
      uploadReplyPhoto: async () => 'photo-314_45',
      photoFetch: async () => photoResponse(),
    });
    try {
      if (situation === 'unknownWelcome')
        app.db
          .prepare('UPDATE chat_introductions SET text=NULL WHERE chat_id=?')
          .run(app.scope.chatId);
      const text = 'сделай на этом фото небо ярче';
      let id = 0;
      app.complete
        .mockResolvedValueOnce(draw('Чужой сюжет'))
        .mockImplementationOnce(async () => {
          if (situation === 'withdrawn') app.hideVkMessage(id);
          return {
            ...answer,
            text: situation === 'uncertain' ? 'Не уверен' : situation === 'ask' ? 'ASK' : 'EDIT',
          };
        })
        .mockResolvedValue(answer);
      id = app.submit(
        '[club314|Пенёк] ' + text,
        situation === 'attached' ? peer : 41,
        undefined,
        peer,
        false,
        undefined,
        situation === 'two' || situation === 'repeat'
          ? [photoAttachment(7), photoAttachment(situation === 'repeat' ? 7 : 5)]
          : situation === 'lost'
            ? []
            : [photoAttachment(7)],
      );
      const trace = await app.trace(id, 8000);
      if (situation === 'attached' || situation === 'unknownWelcome') {
        expect(generateImage).toHaveBeenCalledExactlyOnceWith(
          text,
          '1024x1024',
          expect.any(AbortSignal),
          { mediaType: 'image/png', base64: testPhotoBytes[0] },
        );
        expect(app.sends.at(-1)?.attachments).toEqual(photo);
        if (situation === 'attached') {
          expect(
            app.db
              .prepare("SELECT user_id,outcome FROM member_events WHERE operation='edit'")
              .all(),
          ).toEqual([{ user_id: 'vk:' + peer, outcome: 'delivered' }]);
        }
      } else {
        expect(generateImage).not.toHaveBeenCalled();
        expect(app.db.prepare('SELECT count(*) FROM image_generation_attempts').pluck().get()).toBe(
          0,
        );
        expect(app.sends.some((m) => m.attachments?.length || m.text.includes('/нарисуй '))).toBe(
          false,
        );
        if (situation === 'ask') {
          expect(trace.payload.tools).toContainEqual(
            expect.objectContaining({ name: 'generate_image', outcome: 'success' }),
          );
          expect(app.sends.at(-1)?.text).toBe(ask);
        }
        if (['two', 'repeat', 'lost'].includes(situation))
          expect(app.sends.at(-1)?.text).toBe(photoQuestion);
      }
    } finally {
      await app.close();
    }
  },
  12500,
);

test('до нового рисунка проверяется квота на подпись, успешный результат получает одну реплику модели', async () => {
  const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
  const complete = vi.fn<LlmClient['complete']>(async () => ({
    ...answer,
    text: 'На связи Макс!\n{{data}}',
  }));
  const app = await fixture({
    generateImage,
    personaClient: { complete },
    uploadReplyPhoto: async () => 'photo-' + group + '_45',
  });
  try {
    complete.mockClear();
    const budgets = tokenBudgetStore(app.storage);
    budgets.update(app.scope, true, { total: 1 }, Date.now());
    const rejected = app.submit('[club314|Пенёк] /нарисуй реку');
    await app.trace(rejected, 12000);
    expect(generateImage).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    expect(app.sends.at(-1)?.text).toContain('Бюджет токенов');
    budgets.update(app.scope, true, { total: null }, Date.now());
    complete.mockResolvedValueOnce({ ...answer, text: 'Лови мой рисунок!' });
    const accepted = app.submit('[club314|Пенёк] /нарисуй лодку');
    await app.trace(accepted, 12000);
    expect(generateImage).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledOnce();
    expect(complete.mock.calls[0]![0].messages[0]!.text).toContain('Макс');
    expect(app.sends.at(-1)).toMatchObject({ text: 'Лови мой рисунок!', attachments: photo });
  } finally {
    await app.close();
  }
}, 30000);

test.each([
  [peer, false],
  [41, false],
  [peer, true],
  [41, true],
] as const)(
  'один готовый рисунок без подмены ошибкой подписи, диалог %i, правка %s',
  async (destination, edit) => {
    const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
    const uploadReplyPhoto = vi.fn(async () => 'photo-' + group + '_45');
    const complete = vi.fn<LlmClient['complete']>(async () => ({
      ...answer,
      text: 'Сверимся!\n{{data}}',
    }));
    const app = await fixture({
      generateImage,
      uploadReplyPhoto,
      personaClient: { complete },
      maintainLease: true,
      model: 'deepseek-v4.1-flash',
      modelContextTokens: 1000000,
      threshold: 50,
      photoFetch: async () => photoResponse(),
    });
    try {
      if (destination === 41) {
        const hello = app.submit('Привет', 41, undefined, destination);
        await until(() => expect(app.sends.some((s) => s.peer_id === 41)).toBe(true));
        await app.trace(hello, 15000, destination);
      }
      complete.mockClear();
      const answers: LlmResult[] = [
        { ...answer, text: '' },
        { ...answer, text: 'Сейчас не могу нарисовать.' },
        { ...answer, text: 'Лови! {{data}}' },
        { kind: 'error', code: 'server', message: 'test' },
        { ...answer, text: 'Взгляни на картинку!' },
      ];
      for (const [index, reply] of answers.entries()) {
        app.at(65000 * index);
        complete.mockResolvedValueOnce(reply);
        if (edit)
          app.complete
            .mockResolvedValueOnce(draw('Пробная правка'))
            .mockResolvedValueOnce({ ...answer, text: 'EDIT' });
        const before = app.sends.length;
        const id = app.submit(
          (destination === peer ? '[club314|Пенёк] ' : '') +
            (edit ? 'сделай на этом фото небо ярче ' : '/нарисуй маяк ') +
            index,
          41,
          undefined,
          destination,
          false,
          undefined,
          edit ? [photoAttachment(7 + index)] : [],
        );
        const trace = await app.trace(id, 20000, destination);
        const valid = index === answers.length - 1;
        expect(trace.payload.media).toContainEqual({
          operation: 'image_caption',
          source: 'generated',
          outcome: valid ? 'ok' : 'empty',
        });
        expect(trace.payload.publication.status).toBe('delivered');
        expect(app.sends.slice(before)).toEqual([
          expect.objectContaining({
            peer_id: destination,
            attachments: photo,
            text: valid ? 'Взгляни на картинку!' : '',
          }),
        ]);
        expect(complete).toHaveBeenCalledTimes(index + 1);
        expect(generateImage).toHaveBeenCalledTimes(index + 1);
        expect(uploadReplyPhoto).toHaveBeenCalledTimes(index + 1);
      }
    } finally {
      await app.close();
    }
  },
  90000,
);
