import sharp from 'sharp';
import { expect, test, vi } from 'vitest';
import { openAiImageGenerator } from '../src/images/openai';

test('Flare получает описание и параметры одного рисунка, JPEG декодируется и сохраняет расход', async () => {
  const bytes = await sharp({
    create: { width: 1024, height: 1024, channels: 3, background: '#124054' },
  })
    .jpeg()
    .toBuffer();
  const encoded = bytes.toString('base64');
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      data: [{ b64_json: encoded }],
      usage: { input_tokens: 15, output_tokens: 601 },
    }),
  );
  const result = await openAiImageGenerator('synthetic', fetch)(
    'Лодка ночью',
    '1024x1024',
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    kind: 'ready',
    inputTokens: 15,
    outputTokens: 601,
    photo: { base64: encoded, mediaType: 'image/jpeg' },
  });
  expect(String(fetch.mock.calls[0]?.[0])).toBe('https://api.openai.com/v1/images/generations');
  expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual({
    model: 'gpt-image-2.6-flare',
    n: 1,
    quality: 'medium',
    size: '1024x1024',
    prompt: 'Лодка ночью',
    output_format: 'jpeg',
    output_compression: 88,
  });
});

test('отказ и неопределённый исход учитываются по-разному', async () => {
  const signal = new AbortController().signal;
  const service = (fetch: typeof globalThis.fetch) =>
    openAiImageGenerator('synthetic', fetch)('Мост', '1536x1024', signal);
  expect((await service(async () => new Response('', { status: 403 }))).kind).toBe('rejected');
  expect((await service(async () => new Response('', { status: 503 }))).kind).toBe('unknown');
  expect(
    (
      await service(async () => {
        throw new Error('Сбой связи');
      })
    ).kind,
  ).toBe('unknown');
  expect(
    (await service(async () => Response.json({ data: [{ b64_json: 'bm90LWltYWdl' }] }))).kind,
  ).toBe('unknown');
});

test.runIf(process.env.RUN_OPENAI_IMAGE_GENERATION === '1')(
  'настроенный Flare создаёт синтетический JPEG',
  async () => {
    const key = process.env.OPENAI_API_KEY?.trim();
    if (!key) throw new Error('Для проверки доступа нужно задать OPENAI_API_KEY.');
    const result = await openAiImageGenerator(key)(
      'Одна красная деревянная лодка на спокойном озере ночью. Видны тёмно-синее небо, звёзды и отражение лодки в воде. Без надписей.',
      '1024x1024',
      new AbortController().signal,
    );
    expect(result.kind).toBe('ready');
    if (result.kind !== 'ready') return;
    const target = process.env.IMAGE_EVAL_FILE;
    if (target) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(target, Buffer.from(result.photo.base64, 'base64'), {
        flag: 'wx',
        mode: 0o600,
      });
    }
  },
  80_000,
);

test('правка отправляет в OpenAI одно выбранное фото и текст, без истории и ссылок VK', async () => {
  const source = await sharp({
    create: { width: 32, height: 24, channels: 3, background: '#998210' },
  })
    .png()
    .toBuffer();
  const jpeg = await sharp(source).resize(1024, 1024).jpeg().toBuffer();
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({
      data: [{ b64_json: jpeg.toString('base64') }],
      usage: { input_tokens: 420, output_tokens: 705 },
    }),
  );
  const edit = openAiImageGenerator('synthetic', fetch);
  const request = 'добавь фотке улетности';
  const input = { mediaType: 'image/png' as const, base64: source.toString('base64') };
  const result = await edit(request, '1024x1024', new AbortController().signal, input);
  expect(result).toMatchObject({ kind: 'ready', inputTokens: 420, outputTokens: 705 });
  expect(fetch).toHaveBeenCalledOnce();
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe('https://api.openai.com/v1/images/edits');
  expect(new Headers(init?.headers).has('Content-Type')).toBe(false);
  const data = init!.body as FormData;
  expect(data).toBeInstanceOf(FormData);
  const [file] = data.getAll('image[]') as File[];
  expect(file?.type).toBe('image/png');
  expect(Buffer.from(await file!.arrayBuffer())).toEqual(source);
  data.delete('image[]');
  expect(Object.fromEntries(data.entries())).toEqual({
    model: 'gpt-image-2.6-flare',
    n: '1',
    prompt: request,
    size: '1024x1024',
    quality: 'medium',
    output_format: 'jpeg',
    output_compression: '88',
  });
  expect(
    (
      await edit(request, '1024x1024', new AbortController().signal, {
        ...input,
        base64: 'bad%data',
      })
    ).kind,
  ).toBe('rejected');
  expect(fetch).toHaveBeenCalledOnce();
});
