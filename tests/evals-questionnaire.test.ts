import type { LlmRequest } from '../src/llm/types';
import { expect, test, vi } from 'vitest';
import { completionCases, runQuestionnaireCompletion } from '../src/evals/questionnaire-model';

test('размеченные реплики проверяют действия, позиции, фиксацию и ответы двум тёзкам', async () => {
  const results = await runQuestionnaireCompletion();
  expect(results.filter((r) => r.outcome !== 'passed')).toEqual([]);
  expect(results).toHaveLength(completionCases.length);
  expect(results[0]?.questionnaire).toMatchObject({
    authors: 2,
    calls: 1,
    fields: 0,
    completed: false,
  });
  expect(results[1]?.questionnaire).toMatchObject({
    authors: 2,
    calls: 3,
    fields: 1,
    completed: true,
  });
  expect(results.filter((r) => r.questionnaire?.completed)).toHaveLength(7);
  expect(results.find((r) => r.scenarioId.endsWith('-ordered'))?.questionnaire?.fields).toBe(16);
}, 30000);

test('при ошибке разметки оценка видит пропуск настоящих ответов и не пишет тексты', async () => {
  const complete = vi.fn(async (_request: LlmRequest) => ({
    kind: 'complete' as const,
    text: '{"intent":"view_self"}',
    usage: { input: 11, output: 7 },
  }));
  const rows = await runQuestionnaireCompletion({ client: { complete }, model: 'test' });
  expect(complete).toHaveBeenCalledTimes(completionCases.length);
  expect(complete.mock.calls[0]?.[0].maxOutputTokens).toBe(2048);
  expect(rows.at(-1)?.outcome).toBe('failed');
  expect(rows.at(-1)?.questionnaire).toMatchObject({ inputTokens: 11, outputTokens: 7, fields: 0 });
  expect(JSON.stringify(rows)).not.toContain('А моя где');
}, 30000);
