import { expect, test } from 'vitest';
import { createAgentLoop } from '../src/core/agent-loop/service';
import type { LoopTools } from '../src/core/agent-loop/types';
import type { LlmResult, LlmToolCall } from '../src/llm/types';
import { agentInput } from './helpers/agent-loop';

const read = { name: 'read', id: '1', arguments: '{}' };
const write = { name: 'write', id: '2', arguments: '{"a":1,"b":2}' };
const reply = { name: 'respond_topic', id: '3', arguments: '{}' };
const batch = (...calls: LlmToolCall[]): LlmResult => ({
  kind: 'tool_calls',
  text: null,
  calls,
  usage: { input: 23, output: 4 },
});
const mixed = batch(read, reply);
const answer: LlmResult = { kind: 'complete', text: 'Итог', usage: { input: 10, output: 3 } };

async function run(
  script: LlmResult[],
  options: { deny?: number; initiative?: boolean; steps?: number } = {},
) {
  const executed: string[] = [];
  let sent = 0;
  const tools: LoopTools = {
    initiative: !!options.initiative,
    stepLimit: () => options.steps ?? Infinity,
    helperSteps: () => 0,
    current: () => true,
    actionToolNames: ['write'],
    async schemas() {
      return [read, write, reply].map(({ name }) => ({
        name,
        description: name,
        parameters: { type: 'object' },
      }));
    },
    beginBatch() {},
    async execute(call) {
      executed.push(call.name);
      return call.name === 'respond_topic' ? { kind: 'topic_answer', text: 'Итог' } : 'Готово';
    },
    trace: () => [],
    sourceIds: () => [],
    labels: () => [],
  };
  const loop = createAgentLoop(
    { complete: async () => script[sent++] ?? answer },
    {},
    undefined,
    (_request, ordinal) => (ordinal === options.deny ? 'token_budget_exhausted' : true),
    tools,
  );
  const result = await loop.run(agentInput());
  return { result, sent, executed };
}

test('одиночное завершающее действие не требует нового выбора', async () => {
  const turn = await run([batch(reply)]);
  expect(turn).toMatchObject({
    result: { kind: 'complete' },
    sent: 1,
    executed: ['respond_topic'],
  });
  expect(turn.result.summary).not.toHaveProperty('mixedToolCalls');
});

test('квота на повтор проверяется после учёта обеих квитанций', async () => {
  const turn = await run([batch(read), mixed, batch(reply)], { deny: 3 });
  expect(turn).toMatchObject({
    sent: 2,
    executed: ['read'],
    result: {
      kind: 'token_budget_exhausted',
      summary: {
        attemptsPerStep: [1, 1],
        mixedToolCalls: true,
        usage: { input: { knownTokens: 46 }, output: { knownTokens: 8 } },
      },
    },
  });
});

test('одно новое чтение разрешено, второй конфликт в том же ответе окончателен', async () => {
  const turn = await run([mixed, batch(read), mixed, batch(reply)]);
  expect(turn).toMatchObject({
    sent: 3,
    executed: ['read'],
    result: { kind: 'error', code: 'mixed_tool_calls' },
  });
});

test('изменение номера уже выполненного чтения не позволяет повторить его', async () => {
  const turn = await run([batch(read), mixed, batch({ ...read, id: '4' }), answer]);
  expect(turn).toMatchObject({ sent: 4, executed: ['read'], result: { kind: 'complete' } });
});

test('повторный выбор не разрешает заново выполнить принятое действие', async () => {
  const again = { ...write, id: '5', arguments: '{"b":2,"a":1}' };
  const turn = await run([batch(write), mixed, batch(again)]);
  expect(turn).toMatchObject({
    sent: 3,
    executed: ['write'],
    result: { kind: 'error', code: 'mixed_tool_calls' },
  });
});

test.each([
  [mixed, { initiative: true }],
  [mixed, { steps: 1 }],
  [batch({ ...read, name: 'hidden' }, reply), {}],
])('без допуска весь набор отклонён до выполнения и повтора — %j %j', async (first, options) => {
  const turn = await run([first, batch(reply)], options);
  expect(turn).toMatchObject({
    sent: 1,
    executed: [],
    result: { kind: 'error', summary: { errorCode: 'mixed_tool_calls' } },
  });
});

test('при повторном выборе отвергается и пара обычных чтений', async () => {
  const turn = await run([mixed, batch(read, { ...read, id: 'new' })]);
  expect(turn).toMatchObject({ sent: 2, executed: [], result: { code: 'mixed_tool_calls' } });
});
