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
