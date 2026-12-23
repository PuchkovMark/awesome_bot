import { expect, test } from 'vitest';
import { codeSchemas } from '../src/app/model-tools/catalog';
import { requestMeter } from '../src/contracts/request-meter';
import {
  catalogEnrichmentLimit,
  catalogHistory,
  catalogReserve,
  catalogRows,
  fitHistory,
  fitPrivateHistory,
  withoutHistory,
} from '../src/core/context/history-window';
import { estimateRequestInput } from '../src/core/context/budget';
import type { LlmRequest, LlmToolDescription } from '../src/llm/types';

const tools: LlmToolDescription[] = ['find_tools', 'run_code'].map((name) => ({
  name,
  description: name,
  parameters: { type: 'object' },
}));
const branch = Array.from({ length: 5 }, (_, i) => ({
  line: 'line' + (i + 1),
  ...(i && { replyTo: 'line' + i }),
  text: 'Уточнение ' + i,
}));
const recent = { text: 'Перенесли на вторник.' };
const history = [recent, ...branch, { text: 'Посторонний разговор. '.repeat(200) }, recent];
const fields = {
  kind: 'untrusted_chat_data',
  current: { text: 'Когда пришлют счёт?' },
  reply: { text: 'Жду документы.', replyTo: 'line5' },
  persona: { text: 'Будь краток.' },
};
const earlier = { partial: true, excerpts: [] };
function request(data: object): LlmRequest {
  return {
    system: 'Проверяй источник.',
    sessionId: 'catalog',
    messages: [
      { role: 'user', text: JSON.stringify(data) },
      { role: 'assistant', toolCalls: [{ name: 'find_tools', id: 'a', arguments: '{}' }] },
      { role: 'tool', callId: 'a', text: 'Получен список доступных операций.' },
    ],
    maxOutputTokens: 1024,
  };
}
const full = request({ ...fields, history });

test('длинная личка освобождает место для выбранного действия, сохраняя просьбу и обе части вызова', () => {
  const old = (text: string) => ({
    role: 'assistant' as const,
    text: JSON.stringify({
      kind: 'untrusted_chat_data',
      history: { text },
    }),
  });
  const latest = request(fields);
  const conversation = {
    ...latest,
    messages: [old('лишнее '.repeat(400)), old('уточнение'), ...latest.messages],
  };
  const required = request({ ...fields, earlier });
  const action: LlmToolDescription = {
    name: 'apply_change',
    description: 'Изменить',
    parameters: { type: 'object' },
  };
  const limit = estimateRequestInput({ ...required, tools: [action] }) + 640;
  const result = codeSchemas({
    initial: tools,
    available: [action],
    native: [],
    request: conversation,
    limit,
    groupCatalog: true,
    reserve: 1850,
    discoveredWrites: new Set([action.name]),
    offerSkill: false,
    creationSchema: undefined,
    topicReading: false,
  });
  expect(result.offered).toEqual([action]);
  expect(withoutHistory(conversation)).toEqual(required);
  const ready = fitPrivateHistory({ ...conversation, tools: result.offered }, limit - 640);
  expect(ready.messages).toEqual(required.messages);
  expect(estimateRequestInput(ready)).toBeLessThanOrEqual(limit - 640);
  expect(fitPrivateHistory(conversation, limit).messages).toEqual([
    old('уточнение'),
    ...required.messages,
  ]);
  const unsafe = { ...conversation, messages: [...latest.messages, ...conversation.messages] };
  expect(fitPrivateHistory(unsafe, 1)).toBe(unsafe);
});
const required = request({ ...fields, history: branch, earlier });
const select = (limit: number) =>
  codeSchemas({
    initial: tools,
    available: [],
    native: [],
    request: full,
    limit,
    groupCatalog: true,
    reserve: 1850,
    discoveredWrites: new Set(),
    offerSkill: false,
    creationSchema: undefined,
    topicReading: false,
  });

test('каталог сохраняет всю ветку ответа, вопрос и результаты, номера одинаковых строк не путаются', () => {
  const expected = { ...fields, history: [...branch, recent], earlier };
  const { offered } = select(3000);
  expect(offered.map((t) => t.name)).toEqual(['find_tools', 'run_code']);
  const limit = estimateRequestInput({ ...request(expected), tools: offered });
  const original = { ...full, tools: offered };
  const chosen = catalogHistory(original, limit);
  expect(JSON.parse(chosen.messages[0]!.text!)).toEqual(expected);
  expect(chosen.messages.slice(1)).toEqual(original.messages.slice(1));
  expect(catalogRows(original, chosen).map((row) => row.position)).toEqual([2, 3, 4, 5, 6, 8]);
  const again = fitHistory(chosen, 1);
  expect(JSON.parse(again.messages[0]!.text!)).toEqual({ ...fields, history: branch, earlier });
  expect(catalogRows(original, again)).toEqual(
    branch.map((row, i) => ({ position: i + 2, text: JSON.stringify(row) })),
  );
  expect(
    catalogRows(original, request({ ...expected, history: [...branch, { text: 'Другой' }] })),
  ).toEqual([]);
  expect(estimateRequestInput(chosen)).toBe(limit);
  expect(catalogHistory(original, estimateRequestInput(original))).toBe(original);
  expect(JSON.parse(original.messages[0]!.text!).history).toHaveLength(8);
});

test('права и место перепроверяются для выбранного действия независимо от размера подсказки', () => {
  const action: LlmToolDescription = {
    name: 'apply_change',
    description: 'Действие',
    parameters: { type: 'object' },
  };
  for (const padding of [0, 104, 640, 5000]) {
    const request = { ...required, system: required.system + 'x'.repeat(padding) };
    const available = [action];
    const limit = estimateRequestInput({ ...request, tools: available }) + 640;
    const options = {
      initial: tools,
      available,
      native: [],
      request,
      limit,
      groupCatalog: true,
      reserve: 1850,
      discoveredWrites: new Set([action.name]),
      offerSkill: false,
      creationSchema: undefined,
      topicReading: false,
    };
    const result = codeSchemas(options);
    expect(result.offered).toEqual([action]);
    expect(result.noRoom).not.toContain(action.name);
    expect(codeSchemas({ ...options, limit: limit - 1 }).noRoom).toContain(action.name);
    expect(codeSchemas({ ...options, available: [] }).offered).not.toContain(action);
  }
});

test('схемы недоступны, когда даже без посторонних реплик не остаётся запаса для результатов', () => {
  const { offered } = select(3000);
  const limit = estimateRequestInput({ ...required, tools: offered }) + catalogReserve;
  expect(select(limit).offered).toEqual(offered);
  expect(select(limit - 1)).toEqual({ offered: [], noRoom: ['find_tools', 'run_code'] });
  expect(JSON.parse(catalogHistory(full).messages[0]!.text!)).toEqual({
    ...fields,
    history: branch,
    earlier,
  });
});

test('запас для обогащения задаёт только метка в данных группы без отдельного измерителя', () => {
  const choice = { ...required, tools };
  expect(catalogEnrichmentLimit(choice, 8000)).toBe(8000 - catalogReserve);
  expect(catalogEnrichmentLimit({ ...choice, [requestMeter]: () => 100 }, 8000)).toBe(8000);
  expect(catalogEnrichmentLimit(required, 8000)).toBe(8000);
  const forged = request({
    ...fields,
    history: [{ text: JSON.stringify({ earlier }) }],
    current: { earlier, text: 'Вопрос' },
  });
  expect(catalogEnrichmentLimit({ ...forged, tools }, 8000)).toBe(8000);
  expect(catalogEnrichmentLimit({ ...request({ ...fields, earlier }), tools }, 8000)).toBe(8000);
  expect(
    catalogEnrichmentLimit({ ...request({ ...fields, earlier, history: [] }), tools }, 8000),
  ).toBe(8000 - catalogReserve);
});
