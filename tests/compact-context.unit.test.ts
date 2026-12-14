import { expect, test } from 'vitest';
import {
  compactContext,
  continuationSchemas,
  evidenceWindow,
  finishCompact,
} from '../src/app/model-tools/compact-context';
import { estimateRequestInput } from '../src/core/context/budget';
import type { LlmRequest } from '../src/llm/types';

const request: LlmRequest = {
  system: 'Манера',
  messages: [],
  sessionId: 'fixture',
  maxOutputTokens: 20,
};
const latest = {
  role: 'user',
  text: JSON.stringify({
    current: { text: 'Куда?' },
    reply: { text: 'Туда', line: 'L1' },
    history: [{ text: 'Рядом', replyTo: 'L1' }],
    persona: { name: 'Пенёк' },
  }),
} as const;
const input = {
  request,
  latest,
  limit: 5000,
  group: true,
  recovery: false,
  compactEvidence: [],
  webResults: [],
  webInstruction: '',
  citations: [],
};
const details = (r: LlmRequest) => JSON.parse(r.messages[0]!.text!);
test('без вызова модели проверяем точную границу обязательных данных и схемы', () => {
  const plan = compactContext(input);
  if (plan === 'context_limit') throw Error();
  const limit = estimateRequestInput(plan.base);
  expect(compactContext({ ...input, limit })).toMatchObject({ shortened: false });
  expect(compactContext({ ...input, limit: limit - 1 })).toBe('context_limit');
  const schema = {
    name: 'history_search',
    description: '🔍',
    parameters: { type: 'object' },
  } as const;
  const room = estimateRequestInput({ ...plan.base, tools: [schema] });
  expect(continuationSchemas(plan.base, [schema], room)).toEqual([schema]);
  expect(continuationSchemas(plan.base, [schema], room - 1)).toEqual([]);
  expect(details(plan.base).reply.line).toBeUndefined();
  expect(details(finishCompact(plan, plan.base)).reply.line).toBe('L1');
});
test('лимит UTF-8, повтор, вытеснение и отбор без переноса избыточной выдержки', () => {
  const window = evidenceWindow(8);
  for (const text of ['"да"', '"да"', '"лишнее"', '0']) window.save(text);
  expect(window.items).toEqual(['"да"', '0']);
  window.save('"🌳"');
  expect(window.items).toEqual(['0', '"🌳"']);
  const plan = compactContext({
    ...input,
    compactEvidence: [JSON.stringify('длинный'.repeat(700)), ...window.items],
    recovery: true,
  });
  if (plan === 'context_limit') throw Error();
  expect(plan.shortened).toBe(true);
  expect(plan.reserved).toBe(4744);
  expect(details(plan.base).evidence).toEqual([0, '🌳']);
});
test('при тесном окне сначала сокращаются строки, затем снимается фото, вход неизменен', () => {
  const text = JSON.stringify({
    current: { text: 'лес🌳'.repeat(520) },
    reply: { text: 'снег'.repeat(600) },
    persona: { name: 'Пенёк' },
  });
  const image = { mediaType: 'image/jpeg', base64: 'YWJj' } as const;
  const photo = Object.freeze({ ...latest, text, image });
  const plan = compactContext({ ...input, latest: photo, limit: 1500 });
  if (plan === 'context_limit') throw Error();
  expect(details(plan.base)).toMatchObject({
    current: { truncated: true },
    reply: { truncated: true },
    persona: { name: 'Пенёк' },
    photo: expect.stringContaining('недоступен'),
  });
  expect(plan.base.messages[0]).not.toHaveProperty('image');
  expect(details(plan.base).current.text).not.toContain('�');
  expect(photo).toEqual({ ...latest, text, image });
  expect(estimateRequestInput(plan.base)).toBeLessThanOrEqual(1500);
});

test('история после фото сохраняет персонажа, цитату и только связи с видимыми строками', () => {
  const image = { mediaType: 'image/png', base64: 'YWJj' } as const;
  const prepare = compactContext({
    ...input,
    latest: { ...latest, image },
    compactEvidence: ['17'],
    recovery: true,
  });
  if (prepare === 'context_limit') throw Error();
  const final = finishCompact(prepare, prepare.base);
  expect(final.messages[0]).toMatchObject({ image, role: 'user' });
  expect(details(final)).toMatchObject({
    persona: { name: 'Пенёк' },
    reply: { line: 'L1' },
    history: [{ replyTo: 'L1' }],
    evidence: [17],
  });
  expect(estimateRequestInput(final)).toBeLessThanOrEqual(prepare.reserved);
});
test('не оставляет число без обязательных сведений о периоде и пробелах', () => {
  const result = JSON.stringify({ coverage: 'partial', total: { departed: 0 } });
  const params = { ...input, requiredEvidence: new Set([result]), compactEvidence: ['0', result] };
  const plan = compactContext(params);
  if (plan === 'context_limit') throw Error();
  expect(details(plan.base).evidence).toEqual([JSON.parse(result), 0]);
  expect(compactContext({ ...params, limit: estimateRequestInput(plan.base) - 10 })).toBe(
    'context_limit',
  );
});
