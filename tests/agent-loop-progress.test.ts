import { expect, test } from 'vitest';
import { createAgentLoop } from '../src/core/agent-loop/service';
import { toolProgress } from '../src/core/agent-loop/tool-progress';
import type { LoopTools } from '../src/core/agent-loop/types';
import type { LlmRequest, LlmResult } from '../src/llm/types';

const usage = { input: 40, output: 2 };

test('повтор вычисления сверяет результат всей порции, версию и исход', () => {
  const p = toolProgress();
  const success = (text: string) => ({ kind: 'calculation', outcome: 'success', text }) as const;
  const failure = { kind: 'calculation', outcome: 'failed', text: '{}' } as const;
  const a = success('{"a":1,"b":2}'),
    b = success('{"b":2,"a":1}');
  for (let i = 0; i < 70; i++) {
    p.calculations([success(String(i))], 1, 1);
    expect(p.advice(() => 1)).toBeUndefined();
  }
  p.calculations([a, success('12')], 2, 1);
  p.calculations([b, success('13')], 2, 1);
  expect(p.advice(() => 1)).toBeUndefined();
  p.calculations([a, success('13')], 2, 1);
  expect(p.advice(() => 1)?.final).toBe(false);
  expect(p.advice(() => 2)).toBeUndefined();
  p.calculations([b, success('13')], 2, 2);
  expect(p.advice(() => 2)).toBeUndefined();
  p.calculations([a], 1, 2);
  p.calculations([b], 1, 2);
  expect(p.advice(() => 2)?.final).toBe(false);
  p.calculations([a], 2, 2);
  p.calculations([a], 1, 2);
  expect(p.advice(() => 2)).toBeUndefined();
  p.calculations([failure], 1, 2);
  p.calculations([failure, failure], 2, 2);
  expect(p.advice(() => 2)?.final).toBe(false);
  p.calculations([failure, a], 2, 2);
  expect(p.advice(() => 2)).toBeUndefined();
  p.calculations([failure], 1, 2);
  p.calculations([success('{"error":"code_failed"}')], 1, 2);
  expect(p.advice(() => 2)).toBeUndefined();
  for (let i = 0; i < 3; i++) p.calculations([i % 2 ? a : b], 1, 2);
  expect(p.advice(() => 2)?.final).toBe(true);
});
const input = {
  system: 'Ответь участнику.',
  messages: [{ role: 'user' as const, text: 'Вопрос' }],
  maxOutputTokens: 4096,
  sessionId: 'conversation',
};
const answer = { kind: 'complete' as const, text: 'Готово.', usage };
function batch(turn: number, ...pages: number[]): LlmResult {
  return {
    kind: 'tool_calls',
    text: null,
    usage,
    calls: pages.map((page, i) => ({
      name: 'lookup',
      id: turn + '-' + i,
      arguments: JSON.stringify(turn % 2 ? { page, query: 'x' } : { query: 'x', page }),
    })),
  };
}
function subject(
  script: LlmResult[],
  changes: {
    at?: number;
    deny?: number;
    calculation?: boolean;
    revoke?: number;
    section?: boolean;
    stopAfter?: number;
  } = {},
) {
  const queries: LlmRequest[] = [];
  let reads = 0;
  const tools: LoopTools = {
    helperSteps: () => 0,
    current: () => reads !== changes.revoke && queries.length !== changes.stopAfter,
    ...(changes.section && {
      longTask: {
        prepare: async () => undefined,
        finish: async () => undefined,
        needsSectionText: (text: string) => text === 'служебный блок',
      },
    }),
    stepLimit: () => Infinity,
    readyForAnswer: () => false,
    dataVersion: () => (changes.at === queries.length ? 2 : 1),
    schemas: async () => [
      { name: 'lookup', description: 'Чтение', parameters: { type: 'object' } },
    ],
    beginBatch() {},
    async execute() {
      reads++;
      if (changes.calculation) return { kind: 'calculation', outcome: 'success', text: '12' };
      return String(reads);
    },
    trace: () => [],
    sourceIds: () => [],
    labels: () => [],
    recovery: {
      question: '?',
      window: 1000000,
      inputLimit: 995904,
      outputLimit: 384000,
      remaining: () => 2500000,
    },
  };
  const loop = createAgentLoop(
    {
      async complete(req) {
        queries.push(req);
        return script[queries.length - 1] ?? { kind: 'refused', usage };
      },
    },
    {},
    undefined,
    (_r, ordinal) => (ordinal === changes.deny ? 'token_budget_exhausted' : true),
    tools,
    undefined,
    undefined,
    undefined,
    { meter: () => 1000 },
  );
  return { run: () => loop.run(input), reads: () => reads, queries };
}

test('исправление раздела подчиняется квоте и отзыву, прежнее чтение не повторяется', async () => {
  const script = [batch(1, 1), { ...answer, text: 'служебный блок' }, answer];
  const denied = subject(script, { section: true, deny: 3 });
  expect(await denied.run()).toMatchObject({
    kind: 'token_budget_exhausted',
    summary: { attempts: 2 },
  });
  expect(denied.queries).toHaveLength(2);
  expect(denied.reads()).toBe(1);
  for (const stopAfter of [2, 3]) {
    const cancelled = subject(script, { section: true, stopAfter });
    expect((await cancelled.run()).kind).toBe('cancelled');
    expect(cancelled.queries).toHaveLength(stopAfter);
    expect(cancelled.reads()).toBe(1);
  }
  const ordinary = subject(script);
  expect(await ordinary.run()).toMatchObject({ kind: 'complete', text: 'служебный блок' });
  expect(ordinary.queries).toHaveLength(2);
});

test('после трёх одинаковых результатов нельзя вызвать ещё один инструмент или обойти отмену и квоту', async () => {
  const script = [batch(1, 1), batch(2, 2), batch(3, 3), batch(4, 4), answer];
  const final = subject(script, { calculation: true });
  expect((await final.run()).kind).toBe('tools_not_supported');
  expect(final.queries).toHaveLength(4);
  expect(final.queries.at(-1)!.tools).toBeUndefined();
  expect(final.reads()).toBe(3);
  const cancelled = subject(script, { calculation: true, revoke: 3 });
  expect((await cancelled.run()).kind).toBe('cancelled');
  expect(cancelled.queries).toHaveLength(3);
  const denied = subject(script, { calculation: true, deny: 4 });
  expect((await denied.run()).kind).toBe('token_budget_exhausted');
  expect(denied.queries).toHaveLength(3);
});

test('65 последовательных чтений не теряют расход при сокращении детализации', async () => {
  const f = subject([...Array.from({ length: 65 }, (_, i) => batch(i, i)), answer]);
  const result = await f.run();
  expect(result).toMatchObject({
    kind: 'complete',
    summary: {
      steps: 66,
      attempts: 66,
      usage: { input: { knownTokens: 2640 }, output: { knownTokens: 132 } },
    },
  });
  expect(result.summary.attemptsPerStep).toHaveLength(64);
  expect(f.reads()).toBe(65);
  expect(f.queries.every((r) => r.maxOutputTokens === 384000)).toBe(true);
});
test('размер одной порции 64, запрет 65, несколько порций допустимы', async () => {
  const pages = Array.from({ length: 64 }, (_, i) => i);
  const f = subject([batch(1, ...pages), batch(2, 64), answer]);
  expect((await f.run()).kind).toBe('complete');
  expect(f.reads()).toBe(65);
  const over = subject([batch(1, ...pages, 64)]);
  expect(await over.run()).toMatchObject({ kind: 'error', code: 'invalid_response' });
  expect(over.reads()).toBe(0);
});
test('повтор A–B–A с другими id и порядком полей ведёт к одному итогу без действий', async () => {
  const f = subject([batch(1, 1), batch(2, 2, 1), batch(4, 1), answer]);
  expect(await f.run()).toMatchObject({ kind: 'complete', text: answer.text });
  expect(f.queries).toHaveLength(4);
  expect(f.queries[3]?.tools).toBeUndefined();
  expect(f.reads()).toBe(2);
  const blocked = subject([batch(1, 1), batch(2, 1), batch(3, 1), answer]);
  expect((await blocked.run()).kind).toBe('tools_not_supported');
  expect(blocked.queries).toHaveLength(3);
  expect(blocked.reads()).toBe(1);
});
test('изменение версии даёт перечитать тот же источник', async () => {
  const f = subject([batch(1, 1), batch(2, 1), answer], { at: 2 });
  expect((await f.run()).kind).toBe('complete');
  expect(f.reads()).toBe(2);
});
test.each(['сеть', 'квота', 'повтор'] as const)(
  'сохраняем законченную часть при остановке продолжения — %s',
  async (cause) => {
    const partial = { kind: 'incomplete' as const, usage, text: 'Первый пункт готов. Вто' };
    const f = subject(
      [
        partial,
        cause === 'сеть' ? { kind: 'error', code: 'network', message: 'ошибка' } : partial,
        answer,
      ],
      { deny: cause === 'квота' ? 2 : 3 },
    );
    expect(await f.run()).toMatchObject({
      kind: 'complete',
      text: expect.stringMatching(/^Первый пункт готов\.\s+Ответ оборвался/u),
      summary: { responseRecovery: { outcome: 'partial' } },
    });
    expect(f.queries.length).toBe(cause === 'квота' ? 1 : 2);
  },
);
test.each(['Второй пункт.', 'рой пункт.'])(
  'восстанавливаем обрыв внутри слова — %s',
  async (text) => {
    const f = subject([
      { kind: 'incomplete', usage, text: 'Готово. Вто' },
      { ...answer, text },
    ]);
    expect(await f.run()).toMatchObject({ kind: 'complete', text: 'Готово. Второй пункт.' });
    expect(f.queries[1]?.tools).toBeUndefined();
  },
);
test.each(['Незаконч', 'Незаконч  '])(
  'повтор одного обрывка не становится готовым ответом при stop — «%s»',
  async (text) => {
    const f = subject([
      { kind: 'incomplete', usage, text: 'Незаконч' },
      { ...answer, text },
    ]);
    expect(await f.run()).toMatchObject({
      kind: 'incomplete',
      summary: { responseRecovery: { outcome: 'stopped' } },
    });
    expect(f.queries).toHaveLength(2);
  },
);

test('без первого слова повтор разрешён только один раз с тем же вопросом', async () => {
  const empty = { kind: 'empty' as const, finishReason: 'length' as const, usage };
  const f = subject([empty, empty, answer]);
  expect((await f.run()).kind).toBe('empty');
  expect(f.queries).toHaveLength(2);
  expect(f.queries[1]?.tools).toBeUndefined();
  expect(f.queries[1]?.messages).toEqual(input.messages);
});
