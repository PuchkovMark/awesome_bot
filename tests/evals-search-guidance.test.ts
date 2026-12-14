import { expect, test } from 'vitest';
import { searchGuidanceSamples } from '../src/evals/search-guidance';
import { runScenario } from '../src/evals/runner';

test.each(searchGuidanceSamples)(
  '$scenario.id',
  async ({ scenario, client }) => {
    const result = await runScenario(scenario, client(), {
      timeoutMs: 8000,
      modelContextTokens: 32768,
    });
    expect(result.outcome, JSON.stringify(result)).toBe('passed');
  },
  15000,
);
