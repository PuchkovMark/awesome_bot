import { expect, test } from 'vitest';
import type { LlmClient } from '../src/llm/types';
import { openMastra } from '../src/app/mastra/runtime';
import { createModelClient } from '../src/app/mastra/model';
import { comparisonBudget } from '../src/evals/delegation';
import { runDelegationScenarios } from '../src/evals/runner';
import { delegationReport, writeLocalJson } from '../src/evals/report';
import { compareCase } from './helpers/delegation-comparison';

const model = 'deepseek-v4.1-flash';
test.skipIf(process.env.RUN_DELEGATION_COMPARISON !== '1')(
  'самостоятельный выбор на одинаковых синтетических данных, только с согласованными пределами',
  async () => {
    const key = process.env.OPENCODE_API_KEY;
    const path = process.env.DELEGATION_COMPARISON_REPORT;
    if (!key || !path) throw Error('Для опыта нужны ключ Go и новый путь отчёта.');
    const budget = {
      calls: Number(process.env.DELEGATION_CALLS_PER_MODE),
      input: Number(process.env.DELEGATION_INPUT_PER_MODE),
      output: Number(process.env.DELEGATION_OUTPUT_PER_MODE),
      microsPerMillion: Number(process.env.DELEGATION_MAX_MICROS_PER_MILLION),
      micros: Number(process.env.DELEGATION_MICROS_PER_MODE),
    };
    const cap = comparisonBudget(budget);
    const mastra = await openMastra();
    try {
      const lifetime = AbortSignal.timeout(24 * 60 * 1000);
      const client = (role: 'answer' | 'helper'): LlmClient => ({
        async complete(request) {
          if (lifetime.aborted || cap.totals().stopped) throw Error('Опыт завершён.');
          let settle: ReturnType<typeof cap.reserve> | undefined;
          const llm = createModelClient(
            mastra,
            { provider: 'opencode', apiKey: key, model },
            role,
            {
              timeoutMs: 30000,
              fetch(url, init) {
                const body = String(init.body);
                if (JSON.parse(body).model !== model || settle || lifetime.aborted)
                  throw Error('Запрос вне условий опыта.');
                const margin = 512 + request.messages.length * 32;
                settle = cap.reserve(Buffer.byteLength(body) + margin, request.maxOutputTokens);
                return fetch(url, {
                  ...init,
                  signal: AbortSignal.any([lifetime, ...(init.signal ? [init.signal] : [])]),
                });
              },
            },
          );
          const result = await llm.complete(request);
          settle?.('usage' in result ? result.usage : undefined);
          return result;
        },
      });
      const samples = await runDelegationScenarios((scene, mode) =>
        compareCase(scene, mode, {
          model,
          client: client('answer'),
          auxiliaryClient: client('helper'),
        }),
      );
      const report = delegationReport(samples, 'model');
      await writeLocalJson(path, { model, totals: cap.totals(), report });
      expect(report.eligibleForReview).toBe(true);
    } finally {
      await mastra.shutdown();
    }
  },
  1500000,
);
