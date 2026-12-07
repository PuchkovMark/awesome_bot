import { expect, test, vi } from 'vitest';
import type { GenerateImage } from '../src/contracts/image-generation';
import type { LlmResult } from '../src/llm/types';
import { fixture, group, peer, until } from './helpers/application-response-fixture';

const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNcQAAAAASUVORK5CYII=';
const ready = { kind: 'ready', photo: { mediaType: 'image/png', base64: image } } as const;
const call: LlmResult = {
  kind: 'tool_calls',
  calls: [
    {
      id: 'paint',
      name: 'generate_image',
      arguments: JSON.stringify({ description: 'Красная лодка ночью' }),
    },
  ],
  text: null,
  usage: { input: 10, output: 7 },
};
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
      expect(request.tools?.map(({ name }) => name)).toEqual(['generate_image']);
      return call;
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
    app.complete.mockResolvedValue(call);
    const id = app.submit('[club314|Пенёк] Нарисуй красную лодку');
    expect((await app.trace(id, 7000)).payload.publication.status).toBe('delivered');
    expect(app.sends.at(-1)).toMatchObject({
      peer_id: peer,
      text: 'Не получилось отправить рисунок в VK.',
    });
    expect(app.sends.at(-1)?.attachments).toBeUndefined();
    expect(generateImage).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
}, 12_000);

test.runIf(process.env.RUN_IMAGE_ROUTE_MODEL === '1')(
  'DeepSeek выбирает генератор для явной просьбы и отправляет сохранённый JPEG через подмену VK',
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
      modelClients: { client },
      generateImage,
      uploadReplyPhoto: async () => 'photo-' + group + '_45',
    });
    try {
      const id = app.submit('[club314|Пенёк] Нарисуй красную лодку на озере ночью');
      expect((await app.trace(id, 36_000)).payload.publication.status).toBe('delivered');
      expect(app.sends.at(-1)?.attachments).toEqual(photo);
      expect(generateImage).toHaveBeenCalledOnce();
      const [description] = generateImage.mock.calls[0]!;
      expect(description.toLowerCase()).toMatch(/красн.{0,30}лодк/u);
      expect(description.toLowerCase()).toMatch(/озер|озёр/u);
    } finally {
      await app.close();
    }
  },
  48_000,
);

test('просьба сгенерировать текст не открывает платную генерацию изображений', async () => {
  const generateImage = vi.fn<GenerateImage>();
  const app = await fixture({
    generateImage,
    uploadReplyPhoto: async () => 'photo-' + group + '_45',
  });
  try {
    const id = app.submit('[club314|Пенёк] Сгенерируй текст приглашения');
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
