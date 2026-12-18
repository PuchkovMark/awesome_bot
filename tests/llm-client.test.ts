import { expect, test, vi } from 'vitest';
import { maxMessageImageBytes, maxQuestionPhotos } from '../src/contracts/message-image';
import { createLlmClient } from '../src/llm/index';
import type { LlmRequest } from '../src/llm/index';
import { completion, fakeClient, llmConfig, llmRequest } from './helpers/llm-http';

test('точный Go endpoint, модель, авторизация и буквальные сообщения', async () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => {
    return Response.json(completion());
  });
  const client = createLlmClient(llmConfig, { fetch });
  expect(fetch).not.toHaveBeenCalled();
  expect(await client.complete(llmRequest())).toEqual({
    kind: 'complete',
    text: ' Ответ\n',
    usage: { input: null, output: null },
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions');
  expect(init).toMatchObject({
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer synthetic-key',
      'User-Agent': 'awesome_bot/0.0.0',
      'x-opencode-session': 'synthetic-session',
      'Content-Type': 'application/json',
    },
  });
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(JSON.parse(init.body as string)).toEqual({
    model: llmConfig.model,
    max_tokens: 128,
    messages: [
      { role: 'system', content: 'Инструкции' },
      { role: 'user', content: ' Привет\n' },
    ],
  });
});
test('отдельный клиент принимает ровно предельный размер и число фото из контракта', async () => {
  const { client, fetch } = fakeClient();
  const send = (count: number, bytes: number) => {
    const images = Array.from({ length: count }, (_, index) => ({
      mediaType: 'image/png' as const,
      base64: Buffer.alloc(index === 0 ? bytes : 1).toString('base64'),
    }));
    return client.complete(llmRequest({ messages: [{ role: 'user', text: 'Фото', images }] }));
  };
  await expect(send(maxQuestionPhotos, maxMessageImageBytes)).resolves.toMatchObject({
    kind: 'complete',
  });
  await expect(send(maxQuestionPhotos + 1, 1)).resolves.toMatchObject({ code: 'invalid_request' });
  await expect(send(1, maxMessageImageBytes + 1)).resolves.toMatchObject({
    code: 'invalid_request',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('передаёт одно изображение и текст в пользовательском блоке Chat Completions', async () => {
  const { client, fetch } = fakeClient();
  const bytes = Buffer.from([137, 80, 78, 71, 0xff]);
  await expect(
    client.complete(
      llmRequest({
        messages: [
          {
            role: 'user',
            text: 'Что видно?',
            image: { mediaType: 'image/png', base64: bytes.toString('base64') },
          },
        ],
      }),
    ),
  ).resolves.toMatchObject({ kind: 'complete' });
  const body = JSON.parse(String(fetch.mock.calls[0]![1]!.body));
  expect(body.messages[1]).toEqual({
    role: 'user',
    content: [
      { type: 'text', text: 'Что видно?' },
      {
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,' + bytes.toString('base64') },
      },
    ],
  });
});
test('передаёт до девяти фото в одном пользовательском блоке, включая номер пропуска', async () => {
  const { client, fetch } = fakeClient();
  const one = { mediaType: 'image/png' as const, base64: 'AQID' };
  const images = [one, null, ...Array.from({ length: 7 }, () => one)];
  const message = { role: 'user', text: 'Сравни.', images } as const;
  await expect(client.complete(llmRequest({ messages: [message] }))).resolves.toMatchObject({
    kind: 'complete',
  });
  const wire = JSON.parse(String(fetch.mock.calls[0]![1]!.body)).messages[1].content;
  expect(wire.slice(0, 5)).toEqual([
    { type: 'text', text: 'Сравни.' },
    { type: 'text', text: 'Фото №1' },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } },
    { type: 'text', text: 'Фото №2 недоступно.' },
    { type: 'text', text: 'Фото №3' },
  ]);
  expect(wire.at(-2)).toEqual({ type: 'text', text: 'Фото №9' });
  for (const invalid of [
    { ...message, image: one },
    { ...message, role: 'assistant' },
    { ...message, images: [...images, one] },
    { ...message, images: [null, null] },
    { ...message, images: [one, { ...one, base64: 'https://private.test/image' }] },
    {
      ...message,
      images: [one, { ...one, base64: Buffer.alloc(2 * 1024 * 1024 + 1).toString('base64') }],
    },
  ])
    expect(
      await client.complete(llmRequest({ messages: [invalid] as LlmRequest['messages'] })),
    ).toMatchObject({ kind: 'error', code: 'invalid_request' });
  expect(fetch).toHaveBeenCalledOnce();
});
test('не отправляет несколько блоков фото, URL, чужую роль или слишком большое тело запроса', async () => {
  const { client, fetch } = fakeClient();
  const image = { mediaType: 'image/png', base64: 'AQID' } as const;
  const message = { role: 'user', text: 'Вопрос', image } as const;
  for (const messages of [
    [message, message],
    [{ ...message, role: 'assistant' }],
    [{ ...message, image: { ...image, base64: 'https://private.example/file' } }],
    [{ ...message, text: '⚡'.repeat(1_500_000) }],
  ]) {
    expect(
      await client.complete(llmRequest({ messages: messages as LlmRequest['messages'] })),
    ).toMatchObject({ kind: 'error', code: 'invalid_request' });
  }
  expect(fetch).not.toHaveBeenCalled();
});
test.each([
  null,
  {},
  { model: '' },
  { ...llmConfig, apiKey: 'secret\nheader' },
  { ...llmConfig, provider: 'other' },
])('неверная конфигурация безопасно отклоняется', (config) => {
  expect(() => createLlmClient(config as typeof llmConfig)).toThrow(
    'Некорректная конфигурация клиента LLM.',
  );
});
test.each([0, -1, NaN, Infinity, 1.1, 2_147_483_648])(
  'неверный timeout %s отклоняется',
  (timeoutMs) => {
    expect(() => createLlmClient(llmConfig, { timeoutMs })).toThrow(
      'Некорректная конфигурация клиента LLM.',
    );
  },
);
test.each([
  { messages: [] },
  { maxOutputTokens: 0 },
  { maxOutputTokens: NaN },
  { system: null },
  { sessionId: 'vk:raw-chat' },
  { sessionId: 'x\r\nheader' },
  { signal: {} },
  { messages: [{ role: 'system', text: 'inject' }] },
  { messages: [{ role: 'assistant' }] },
  { tools: [{ name: 'x', description: '', parameters: { type: 'array' } }] },
])('неверный запрос отклоняется до сети: %j', async (patch) => {
  const { client, fetch } = fakeClient();
  expect(await client.complete(llmRequest(patch as Partial<LlmRequest>))).toMatchObject({
    kind: 'error',
    code: 'invalid_request',
  });
  expect(fetch).not.toHaveBeenCalled();
});
test('циклы и непредставимые схемы не теряются молча', async () => {
  const cyclic: Record<string, unknown> = { type: 'object' };
  cyclic.self = cyclic;
  for (const parameters of [
    cyclic,
    { type: 'object', value: undefined },
    { type: 'object', value: NaN },
    { type: 'object', value: 1n },
  ]) {
    const { client, fetch } = fakeClient();
    const request = llmRequest({
      tools: [{ name: 'x', description: '', parameters: parameters as never }],
    });
    expect(await client.complete(request)).toMatchObject({ code: 'invalid_request' });
    expect(fetch).not.toHaveBeenCalled();
  }
});
test('разреженные массивы инструментов и вызовов отклоняются до HTTP', async () => {
  const holes = new Array(1);
  for (const patch of [{ tools: holes }, { messages: [{ role: 'assistant', toolCalls: holes }] }]) {
    const { client, fetch } = fakeClient();
    expect(await client.complete(llmRequest(patch as Partial<LlmRequest>))).toMatchObject({
      code: 'invalid_request',
    });
    expect(fetch).not.toHaveBeenCalled();
  }
});
test('сигнал с одним подделанным прототипом безопасно отклоняется до HTTP', async () => {
  const { client, fetch } = fakeClient();
  const signal = Object.create(AbortSignal.prototype) as AbortSignal;
  await expect(client.complete(llmRequest({ signal }))).resolves.toMatchObject({
    code: 'invalid_request',
  });
  expect(fetch).not.toHaveBeenCalled();
});
test('служебные поля запроса считываются один раз при создании снимка', async () => {
  let reads = 0;
  const request = llmRequest();
  Object.defineProperty(request, 'sessionId', {
    get() {
      reads++;
      return reads === 1 ? 'opaque' : 'vk:raw';
    },
  });
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    expect(init.headers).toMatchObject({ 'x-opencode-session': 'opaque' });
    return Response.json(completion());
  });
  const result = await createLlmClient(llmConfig, { fetch }).complete(request);
  expect(result.kind).toBe('complete');
  expect(reads).toBe(1);
});

test.each([
  ['deepseek-v4.1-flash', true, true],
  ['deepseek-v4.1-flash', false, false],
  ['claude-haiku-5-5', false, false],
  ['other-model', true, false],
] as const)('мышление %s, основной разговор %s', async (model, mainConversation, expected) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json(completion()));
  const client = createLlmClient({ ...llmConfig, model }, { mainConversation, fetch });
  await client.complete(llmRequest());
  const payload = JSON.parse(String(fetch.mock.calls[0]![1]!.body));
  expect(payload.reasoning_effort).toBe(expected ? 'max' : undefined);
  expect(payload.thinking).toEqual(expected ? { type: 'enabled' } : undefined);
  expect(payload.max_tokens).toBe(llmRequest().maxOutputTokens);
});

test('различает отказ провайдера по окну и обычный некорректный запрос без пересылки тела ошибки', async () => {
  for (const [body, expected] of [
    [
      { error: { code: 'context_length_exceeded', message: 'private user text' } },
      'context_length',
    ],
    [{ error: { code: 'other', message: 'invalid argument' } }, 'http'],
  ] as const) {
    const client = createLlmClient(llmConfig, {
      fetch: async () => Response.json(body, { status: 400 }),
    });
    const result = await client.complete(llmRequest());
    expect(result).toMatchObject({ kind: 'error', code: expected });
    expect(JSON.stringify(result)).not.toContain('private user text');
  }
});
