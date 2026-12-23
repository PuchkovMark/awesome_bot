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

test.each([false, true])(
  'безопасная причина вместо тела ответа, правка снимка %s',
  async (edit) => {
    const sample = { mediaType: 'image/jpeg' as const, base64: 'dGVzdA==' };
    const run = (fetch: typeof globalThis.fetch, signal = new AbortController().signal) =>
      openAiImageGenerator('synthetic', fetch)(
        'Частный запрос',
        '1024x1024',
        signal,
        edit ? sample : undefined,
      );
    const fetch = vi.fn<typeof globalThis.fetch>();
    expect(await run(fetch, AbortSignal.abort())).toEqual({
      kind: 'rejected',
      imageIssue: 'cancelled',
    });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRejectedValueOnce(new Error('секрет провайдера'));
    expect(await run(fetch)).toEqual({ kind: 'unknown', imageIssue: 'network' });
    for (const status of [403, 429, 500, 502]) {
      const refusal = status < 500;
      fetch.mockResolvedValueOnce(new Response('секрет провайдера', { status }));
      expect(await run(fetch)).toEqual({
        kind: refusal ? 'rejected' : 'unknown',
        imageIssue: refusal ? 'rejected' : 'http',
        httpStatus: status,
      });
    }
    for (const [response, imageIssue] of [
      [new Response('x', { headers: { 'Content-Length': '4000000' } }), 'response'],
      [new Response(new Uint8Array(3 * 1024 * 1024 + 1)), 'response'],
      [new Response('не JSON'), 'response'],
      [Response.json({ data: [] }), 'response'],
      [Response.json({ data: [{ b64_json: 'bm90LWltYWdl' }] }), 'image'],
      [
        Response.json({
          data: [
            {
              b64_json: (
                await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
                  .jpeg()
                  .toBuffer()
              ).toString('base64'),
            },
          ],
        }),
        'image',
      ],
      [
        new Response(
          new ReadableStream({
            start(c) {
              c.error(new Error('не записывать'));
            },
          }),
        ),
        'network',
      ],
    ] as const) {
      fetch.mockResolvedValueOnce(response);
      expect(await run(fetch)).toEqual({ kind: 'unknown', imageIssue, httpStatus: 200 });
    }
    const abort = new AbortController();
    expect(
      await run(async () => {
        abort.abort();
        throw Error();
      }, abort.signal),
    ).toEqual({ kind: 'unknown', imageIssue: 'cancelled' });
    const clock = vi
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(AbortSignal.abort(new DOMException('', 'TimeoutError')));
    try {
      expect(
        await run(async () => {
          throw Error();
        }),
      ).toEqual({ kind: 'unknown', imageIssue: 'timeout' });
    } finally {
      clock.mockRestore();
    }
  },
);

const mib = 1024 * 1024;
const generate = (response: Response) =>
  openAiImageGenerator('test', async () => response)(
    'Тест',
    '1024x1024',
    new AbortController().signal,
  );
const one = (encoded: string) => JSON.stringify({ data: [{ b64_json: encoded }] });

test('объявленный и фактический объёмы ответа ограничены независимо от старого порога', async () => {
  const encoded = (
    await sharp({ create: { width: 1024, height: 1024, channels: 3, background: 'red' } })
      .jpeg()
      .toBuffer()
  ).toString('base64');
  const body = one(encoded);
  for (const bytes of [3 * mib, 3 * mib + 1, 7 * mib]) {
    const result = await generate(
      new Response(body.padEnd(bytes), { headers: { 'Content-Length': String(bytes) } }),
    );
    expect(result.kind).toBe('ready');
  }
  for (const stage of ['declared', 'stream']) {
    const bytes = 7 * mib + 1;
    const data = stage === 'declared' ? body : body.padEnd(bytes);
    const result = await generate(
      new Response(data, {
        headers: { 'Content-Length': stage === 'declared' ? String(bytes) : '10' },
      }),
    );
    expect(result).toEqual({
      kind: 'unknown',
      httpStatus: 200,
      imageIssue: 'size',
      imageSize: { stage, limit: 7 * mib, bytes },
    });
  }
  expect(await generate(new Response(one('!'.repeat(128))))).toMatchObject({
    kind: 'unknown',
    imageIssue: 'image',
  });
  expect(await generate(new Response('{"stage":"secret","data":[]}'))).toEqual({
    kind: 'unknown',
    imageIssue: 'response',
    httpStatus: 200,
  });
}, 60000);

test('закодированное поле и JPEG имеют разные пределы, данные не попадают в диагностику', async () => {
  const max = 5 * mib;
  const chars = Math.ceil(max / 3) * 4;
  expect(await generate(new Response(one('a'.repeat(chars + 1))))).toMatchObject({
    kind: 'unknown',
    imageIssue: 'size',
    imageSize: { stage: 'base64', bytes: chars + 1, limit: chars },
  });
  const bytes = Buffer.alloc(max + 1, 42);
  expect(await generate(new Response(one(bytes.toString('base64'))))).toMatchObject({
    kind: 'unknown',
    imageIssue: 'size',
    imageSize: { stage: 'jpeg', bytes: max + 1, limit: max },
  });
  expect(await generate(new Response(one(bytes.subarray(1).toString('base64'))))).toMatchObject({
    kind: 'unknown',
    imageIssue: 'image',
  });
}, 60000);
