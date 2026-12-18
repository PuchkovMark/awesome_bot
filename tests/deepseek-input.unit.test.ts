import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { deepSeekModel, loadDeepSeekCounter } from '../src/llm/deepseek-input';
import { estimateRequestInput } from '../src/core/context/budget';
import { requestBudget } from '../src/core/context/request-budget';
import { prepareRequest } from '../src/llm/validation';
import type { LlmRequest } from '../src/llm/types';

const user = { role: 'user', text: '🪐 Привет! 你好' } as const;
const input = {
  system: 'Система.',
  sessionId: 'test',
  maxOutputTokens: 4096,
  messages: [user],
} satisfies LlmRequest;
const tools = [
  {
    name: 'find_tools',
    description: 'Отыщи схему',
    parameters: { type: 'object' as const, properties: { query: { type: 'string' } } },
  },
];
const messages = [
  user,
  {
    role: 'assistant',
    toolCalls: [
      { id: '1', name: 'find_tools', arguments: JSON.stringify({ query: 'строка "x" \n' }) },
      { id: '2', name: 'find_tools', arguments: '{"n":[1,true]}' },
    ],
  },
  { role: 'tool', callId: '2', text: '{"b":2}' },
  { role: 'tool', callId: '1', text: '{"a":1}' },
] as const;

test('эталоны DeepSeek V4.1 с reasoning_effort=max и Python tokenizers 0.22.2', async () => {
  const count = (await loadDeepSeekCounter(deepSeekModel))!();
  for (const [request, total] of [
    [input, 42],
    [{ ...input, messages: [user, { role: 'assistant', text: 'Ладно!' }, user] }, 58],
    [{ ...input, tools }, 294],
    [{ ...input, messages, tools }, 399],
    [{ ...input, messages }, 147],
  ] as const) {
    const before = prepareRequest(request, deepSeekModel, true);
    expect(count(request).text).toBe(total);
    expect(prepareRequest(request, deepSeekModel, true)).toEqual(before);
  }
  const photo = {
    ...input,
    messages: [{ ...user, image: { mediaType: 'image/png' as const, base64: 'x'.repeat(400000) } }],
  };
  expect(count(photo)).toMatchObject({ text: 42, media: 1024 });
  const image = photo.messages[0]!.image;
  for (const n of [2, 9]) {
    const images = Array.from({ length: n }, () => image);
    expect(count({ ...input, messages: [{ ...user, images }] })).toMatchObject({
      text: 42,
      media: (1024 + 64) * n,
    });
    expect(
      count({ ...input, messages: [{ ...user, images: [null, ...images.slice(1)] }] }),
    ).toMatchObject({ text: 42, media: 1024 * (n - 1) + 64 * n });
  }
  expect(requestBudget(count, { plain: 100 })(photo).mode).toBe('bytes');
  expect(requestBudget(count)(input).mode).toBe('bytes');
  expect(requestBudget(count, { plain: 100 })(input).input).toBe(142);
  expect(
    requestBudget(count, { results: 100 })({ ...input, messages: [user, messages[2]] }).mode,
  ).toBe('bytes');
});
test('при неизвестной модели, ошибке или испорченном файле остаётся старый подсчёт', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ds-bad-'));
  try {
    await writeFile(join(dir, 'tokenizer.json'), '{}');
    await writeFile(join(dir, 'tokenizer_config.json'), '{}');
    expect(await loadDeepSeekCounter(deepSeekModel, pathToFileURL(dir + '/'))).toBeUndefined();
    expect(await loadDeepSeekCounter('other')).toBeUndefined();
    expect(requestBudget()(input).input).toBe(estimateRequestInput(input));
    expect(
      requestBudget(() => {
        throw Error();
      })(input).input,
    ).toBe(estimateRequestInput(input));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
