import { expect, test, vi } from 'vitest';
import type { GenerateImage } from '../src/contracts/image-generation';
import type { LlmResult } from '../src/llm/types';
import { answer, fixture, group, peer, until } from './helpers/application-response-fixture';
import { photoResponse } from './helpers/vk-photos';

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
const call = draw('Красная лодка ночью');
const photo = [{ type: 'photo', photo: { owner_id: -group, id: 45 } }];

test('в группе вызывается только выданная операция, потеря квитанции и повтор не создают дубль', async () => {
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
    app.complete.mockImplementationOnce(async (request) => {
      expect(
        request.messages.find((m) => m.role === 'tool' && m.callId === 'paint')?.text,
      ).toContain('ready');
      return { ...answer, text: 'Готов рисунок.' };
    });
    app.failSend((caption) => (caption === 'Готов рисунок.' ? 'unknownAfterDelivery' : undefined));
    const requested = app.submit('Пенёк, нарисуй красную лодку ночью');
    expect((await app.trace(requested, 8000)).payload.publication.status).toBe('delivered');
    const sent = app.sends.find((row) => row.reply_message?.conversation_message_id === requested);
    expect(sent?.attachments).toEqual(photo);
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
      app.complete.mockResolvedValueOnce(draw('Планета Венера'));
      const first = app.submit('[club314|Пенёк] Нарисуй планету Венеру');
      await app.trace(first);
      const parent = app.sends.at(-1)!;
      expect(parent.attachments).toEqual(photo);
      generateImage.mockClear();
      app.complete.mockImplementation(async (request) =>
        request.tools?.some(({ name }) => name === 'generate_image')
          ? draw('Скульптура Венеры')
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

test('личка доставляет рисунок после уведомления, а отклонённая генерация освобождает место', async () => {
  const generateImage = vi
    .fn<GenerateImage>()
    .mockResolvedValueOnce({ kind: 'rejected' })
    .mockResolvedValue(ready);
  const app = await fixture({
    generateImage,
    uploadReplyPhoto: async () => 'photo-' + group + '_45',
  });
  try {
    app.submit('Привет', 41, undefined, 41);
    await until(() =>
      expect(
        app.sends.some(
          (row) => row.peer_id === 41 && row.text.includes('OpenAI получает описание'),
        ),
      ).toBe(true),
    );
    app.complete.mockResolvedValue(call);
    const rejected = app.submit('Нарисуй лодку', 41, undefined, 41);
    expect((await app.trace(rejected, 7000, 41)).payload.publication.status).toBe('delivered');
    expect(app.sends.at(-1)?.text).toContain('Не получилось создать рисунок');
    expect(app.db.prepare('SELECT count(*) FROM image_generation_attempts').pluck().get()).toBe(0);
    const delivered = app.submit('Нарисуй красную лодку ночью', 41, undefined, 41);
    expect((await app.trace(delivered, 7000, 41)).payload.publication.status).toBe('delivered');
    expect(app.sends.at(-1)).toMatchObject({ peer_id: 41, attachments: photo });
  } finally {
    await app.close();
  }
}, 15_000);

test('отказ VK при загрузке рисунка до отправки даёт объяснение', async () => {
  const generateImage = vi.fn<GenerateImage>().mockResolvedValue(ready);
  const app = await fixture({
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
        return { ...answer, text: 'Лодку нарисовал, а сюда рисунок прикрепить не вышло.' };
      }
      return request.messages.some((m) => m.role === 'tool' && m.callId === 'paint')
        ? { ...answer, text: 'Вот лодка.' }
        : call;
    });
    const id = app.submit('[club314|Пенёк] Нарисуй красную лодку');
    expect((await app.trace(id, 7000)).payload.publication.status).toBe('delivered');
    expect(app.sends.at(-1)).toMatchObject({
      peer_id: peer,
      text: 'Лодку нарисовал, а сюда рисунок прикрепить не вышло.',
    });
    expect(app.sends.at(-1)?.attachments).toBeUndefined();
    expect(generateImage).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
}, 12_000);

test.runIf(process.env.RUN_IMAGE_ROUTE_MODEL === '1')(
  'DeepSeek вызывает генератор для прямого заказа и для вежливого продолжения в VK',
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
    const id = app.submit('[club314|Пенёк] ' + text);
    expect((await app.trace(id, 6500)).payload.publication.status).toBe('delivered');
    expect(generateImage).not.toHaveBeenCalled();
    expect(
      app.complete.mock.calls
        .flatMap(([request]) => request.tools ?? [])
        .some(({ name }) => name === 'generate_image'),
    ).toBe(false);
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
