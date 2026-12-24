import { expect, test, vi } from 'vitest';
import { createModelClient } from '../src/app/mastra/model';
import { openMastra } from '../src/app/mastra/runtime';
import { modelSteps } from '../src/app/mastra/turns';
import { createAgentLoop } from '../src/core/agent-loop/service';
import { replyObserver } from '../src/core/response-tracing/reply-observer';
import { call, calls, task, result, helperFixture } from './helpers/delegation-fixture';
import { completion, llmConfig, llmRequest, toolCall } from './helpers/llm-http';

test.each([true, false])(
  'Mastra ведёт ответ после чтения, доступ остаётся %s',
  async (keepAccess) => {
    const runtime = await openMastra();
    try {
      const start = vi.spyOn(runtime.getWorkflow('turns'), 'createRun');
      const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
        Response.json(completion('Сверено.')),
      );
      fetch
        .mockResolvedValueOnce(
          Response.json(
            completion(null, 'tool_calls', {
              tool_calls: [toolCall('read', 'history_search', '{}')],
              reasoning_content: 'hidden-reasoning',
            }),
          ),
        )
        .mockResolvedValueOnce(new Response(null, { status: 503 }));
      const observer = replyObserver(0, null);
      const client = observer.client(createModelClient(runtime, llmConfig, 'answer', { fetch }));
      let current = true;
      const execute = vi.fn(async () => {
        current = keepAccess;
        return 'private-search-result';
      });
      const loop = createAgentLoop(
        client,
        { maxSteps: 3, maxAttemptsPerStep: 2, retryServerErrors: true, retryDelayMs: 5 },
        undefined,
        undefined,
        {
          current: () => current,
          async schemas() {
            return [
              {
                name: 'history_search',
                description: 'Поиск',
                parameters: { type: 'object', properties: {} },
              },
            ];
          },
          helperSteps: () => 0,
          beginBatch() {},
          execute,
          trace: () => [],
          labels: () => [],
          sourceIds: () => [5],
        },
      );
      const outcome = await loop.run({
        ...llmRequest(),
        messages: [{ role: 'user', text: 'Поиск' }],
      });
      expect(outcome.kind).toBe(keepAccess ? 'complete' : 'cancelled');
      expect(start).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledOnce();
      expect(outcome.summary.attemptsPerStep).toEqual(keepAccess ? [1, 2] : [1]);
      expect(fetch).toHaveBeenCalledTimes(keepAccess ? 3 : 1);
      for (const [, init] of fetch.mock.calls.slice(1)) {
        expect(JSON.parse(String(init.body)).messages.slice(-1)).toEqual([
          { role: 'tool', tool_call_id: 'read', content: 'private-search-result' },
        ]);
      }
      const log = observer.finish(false);
      expect(log.attempts).toHaveLength(fetch.mock.calls.length);
      expect(JSON.stringify(log)).not.toMatch(/private-search-result|hidden-reasoning/);
    } finally {
      await runtime.shutdown();
    }
  },
  30000,
);

test('ветви помощника ведут раздельные шаги Mastra, ошибка не повторяет шаг', async () => {
  const runtime = await openMastra();
  try {
    const start = vi.spyOn(runtime.getWorkflow('turns'), 'createRun');
    const runSteps = modelSteps(runtime);
    const { execute, attempt, tool } = helperFixture({ runSteps });
    tool.mockImplementation(async ({ id }) => ({ ref: 'read:' + id, text: id, messageIds: [12] }));
    attempt.mockImplementation(async (request) => {
      const { goal } = JSON.parse(request.messages[0]!.text!);
      return request.messages.length === 1
        ? calls(call('history_search', goal, { query: goal }))
        : result('Готово', ['read:' + goal]);
    });
    const jobs = await Promise.all(
      ['первый', 'второй'].map((goal) => execute(task(goal, ['history_search']))),
    );
    expect(jobs.map((j) => j.status)).toEqual(['complete', 'complete']);
    expect(start).toHaveBeenCalledTimes(2);
    expect(tool).toHaveBeenCalledTimes(2);
    expect(attempt).toHaveBeenCalledTimes(4);
    const failure = new Error('interrupted');
    const action = vi.fn(async () => {
      throw failure;
    });
    await expect(runSteps(action)).rejects.toBe(failure);
    expect(action).toHaveBeenCalledOnce();
  } finally {
    await runtime.shutdown();
  }
}, 30000);
