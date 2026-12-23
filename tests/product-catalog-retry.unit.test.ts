import { expect, test } from 'vitest';
import { createAgentLoop } from '../src/core/agent-loop/service';
import type { LoopTools } from '../src/core/agent-loop/types';
import type { LlmResult } from '../src/llm/types';
import { searchFeedback, denySearch } from '../src/tools/search-feedback';
import { agentInput } from './helpers/agent-loop';

const schema = { name: 'find_tools', arguments: '{"query":"product_search"}' };
test.each(['product_search', 'product_compare', 'product_details', 'product_reviews'])(
  'подсказка только для выданной схемы до чтения %s',
  (name) => {
    const advice = searchFeedback();
    const call = { ...schema, arguments: JSON.stringify({ query: name }, null, 1) };
    expect(advice.catalogRetry(call)).toBeUndefined();
    advice.issuedRead(name);
    expect(advice.catalogRetry({ ...schema, arguments: '{}' })).toBeUndefined();
    expect(advice.catalogRetry({ ...call, name: 'run_code' })).toBeUndefined();
    expect(advice.catalogRetry(call)).toContain('callTool("' + name + '"');
    expect(advice.observe(name, denySearch('private_data'), 2)).toEqual({
      searchDenial: 'private_data',
    });
    expect(advice.catalogRetry(call)).toBeUndefined();
    advice.issuedRead(name);
    expect(advice.catalogRetry(call)).toBeUndefined();
    advice.observe(name, { text: '{}', outcome: 'success' }, 3);
    expect(advice.catalogRetry(call)).toBeUndefined();
  },
);

test.each(['квота', 'отзыв', 'нет чтения', 'действие', 'инициатива'])(
  'исправление схемы не расширяет доступ, %s',
  async (scenario) => {
    let calls = 0;
    const executions: string[] = [];
    const offered: string[][] = [];
    const advice = searchFeedback();
    const tools: LoopTools = {
      initiative: scenario === 'инициатива',
      current: () => scenario !== 'отзыв' || calls < 2,
      helperSteps: () => 0,
      stepLimit: () => Infinity,
      actionToolNames: ['write'],
      async schemas() {
        return (
          scenario === 'нет чтения' ? ['find_tools'] : ['find_tools', 'run_code', 'write']
        ).map((name) => ({ name, description: name, parameters: { type: 'object' } }));
      },
      catalogRetry: advice.catalogRetry,
      async execute(call) {
        executions.push(call.name);
        advice.issuedRead('product_search');
        return '{}';
      },
      beginBatch() {},
      trace: () => [],
      sourceIds: () => [],
      labels: () => [],
    };
    const loop = createAgentLoop(
      {
        async complete(request): Promise<LlmResult> {
          offered.push(request.tools?.map((t) => t.name) ?? []);
          calls++;
          const usage = { input: 10, output: 1 };
          if (calls > 2 && (scenario !== 'действие' || calls > 3))
            return { kind: 'complete', text: 'Не проверил.', usage };
          return {
            kind: 'tool_calls',
            text: null,
            calls: [{ ...schema, id: String(calls), name: calls === 3 ? 'write' : 'find_tools' }],
            usage,
          };
        },
      },
      {},
      undefined,
      (_, ordinal) => (scenario === 'квота' && ordinal === 3 ? 'token_budget_exhausted' : true),
      tools,
    );
    const result = await loop.run(agentInput());
    expect(executions).toEqual(['find_tools']);
    if (scenario === 'квота' || scenario === 'отзыв') {
      expect(calls).toBe(2);
      expect(result.kind).toBe(scenario === 'квота' ? 'token_budget_exhausted' : 'cancelled');
    } else {
      expect(offered[2]).toEqual(scenario === 'действие' ? ['run_code'] : []);
      expect(offered.at(-1)).toEqual([]);
    }
  },
);
