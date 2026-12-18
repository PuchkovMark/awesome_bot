import { readFileSync } from 'node:fs';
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

test.each(['local-plans', 'source-selection', 'web-search'])(
  'навык %s направляет за прогнозом к прямому источнику',
  (skill) => {
    const text = readFileSync('src/group-skills/' + skill + '/SKILL.md', 'utf8');
    expect(text).toContain('get_weather');
    expect(text).toContain('Do not retry with web search');
  },
);
