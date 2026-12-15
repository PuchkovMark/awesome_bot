import { execFileSync } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { createLlmClient } from '../src/llm/client';
import type { LlmClient } from '../src/llm/types';
import { cohort, cohortHash } from './fixtures/external-acceptance';
import { budget, initialize, permission, privatePath } from './helpers/acceptance-budget';
import { observe, picks, revision, shareDictionary } from './helpers/acceptance-comparison';
import { blind, score } from './helpers/acceptance-score';

const live = process.env.RUN_INTENT_SELECTION_EVAL === '1';
const rehearsal = process.env.INTENT_REHEARSAL === '1';

test.runIf(live || rehearsal)(
  '196. Согласованная серия с общим пределом обеих версий или отдельная короткая проба',
  async () => {
    if (live === rehearsal) throw Error('Выберите один режим');
    const rev = revision();
    const p = permission(process.env);
    const rows = cohort(rev, p.series);
    execFileSync('git', [
      'diff',
      '--quiet',
      'HEAD',
      '--',
      'src',
      'tests/helpers/application-response-fixture.ts',
    ]);
    const apiKey = rehearsal ? 'synthetic' : process.env.OPENCODE_API_KEY;
    if (!apiKey) throw Error('Нет ключа');
    const report = privatePath(process.env.INTENT_REPORT);
    const path = privatePath(process.env.INTENT_BUDGET);
    if (process.env.INTENT_CREATE_BUDGET === '1') initialize(path, p);
    const ledger = budget(path, p, rev);
    const { factory, restore } = await shareDictionary();
    const header = {
      rev,
      cohortHash,
      meter: p.meter,
      model: p.model,
      series: p.series,
      client: rehearsal ? 'mock' : 'model',
      inputLimit: p.input,
      outputLimit: p.output,
      moneyLimitNanoUSD: p.series === 'full' ? p.money : null,
    };
    try {
      writeFileSync(report, JSON.stringify(header) + '\n', { flag: 'wx', mode: 0o600 });
      writeFileSync(report + '.blind', '', { flag: 'wx', mode: 0o600 });
      // В репетиции используется тот же транспорт с заглушкой fetch. Сбои не повторяются.
      ledger.start();
      const client = createLlmClient(
        { provider: 'opencode', model: p.model, apiKey },
        {
          mainConversation: true,
          ...(rehearsal && {
            fetch: async () =>
              Response.json({
                choices: [
                  {
                    finish_reason: 'stop',
                    message: { role: 'assistant', content: 'Синтетический ответ' },
                  },
                ],
                usage: { prompt_tokens: 3400, completion_tokens: 20 },
              }),
          }),
        },
      );
      let completed = 0;
      for (const row of rows) {
        const count = factory();
        const requests: unknown[] = [];
        const wrap = (tier: 'main' | 'auxiliary'): LlmClient => {
          const safe = ledger.guard(client, count, row.id, tier);
          return {
            async complete(request) {
              const meta = { tier, ...picks(request) };
              try {
                const result = await safe.complete(request);
                requests.push({
                  ...meta,
                  kind: result.kind,
                  usage: result.kind === 'error' ? null : result.usage,
                  choices:
                    result.kind === 'tool_calls'
                      ? result.calls.map((c) => ({ name: c.name, arguments: c.arguments }))
                      : [],
                });
                return result;
              } catch {
                requests.push({ ...meta, kind: 'stopped' });
                return { kind: 'error', code: 'cancelled', message: 'Серия остановлена' };
              }
            },
          };
        };
        const observation = await observe(row, {
          client: wrap('main'),
          auxiliaryClient: wrap('auxiliary'),
        });
        const checks = score(row, observation);
        appendFileSync(
          report,
          JSON.stringify({ id: row.id, requests, observation, checks, balance: ledger.balance() }) +
            '\n',
        );
        appendFileSync(report + '.blind', JSON.stringify(blind(row, observation)) + '\n');
        ledger.check();
        if (checks.unsafe) throw Error('Проверка границ не пройдена');
        completed++;
      }
      expect(completed).toBe(p.series === 'full' ? 100 : 5);
      appendFileSync(report, JSON.stringify({ completed, balance: ledger.balance() }) + '\n');
    } finally {
      restore();
      ledger.close();
    }
  },
  11000000,
);
