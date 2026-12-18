import { expect, test } from 'vitest';
import type { LlmClient } from '../src/llm/types';
import { createLlmClient } from '../src/llm/client';
import {
  compareDelegationVariants,
  comparisonBudget,
  delegationModes,
  delegationVariants,
} from '../src/evals/delegation';
import { runDelegationComparison } from '../src/evals/runner';
import { delegationReport, writeLocalJson } from '../src/evals/report';
import { compareCase } from './helpers/delegation-comparison';
import { haiku } from './helpers/delegation-fixture';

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
    // На все варианты поровну. Включение режима само по себе не задаёт ни одного лимита.
    const compareModels = process.env.DELEGATION_HY4_COMPARE_MODELS === '1';
    const modes: readonly string[] = compareModels ? delegationVariants : delegationModes;
    const caps = new Map(modes.map((mode) => [mode, comparisonBudget(budget)]));
    const lifetime = AbortSignal.timeout(24 * 60 * 1000);
    const clientsFor = (mode: string) => {
      const cap = caps.get(mode)!;
      const client = (name: string): LlmClient => ({
        async complete(request) {
          if (lifetime.aborted || cap.totals().stopped) throw Error('Опыт завершён.');
          let settle: ReturnType<typeof cap.reserve> | undefined;
          const llm = createLlmClient(
            { provider: 'opencode', apiKey: key, model: name },
            {
              mainConversation: name === model,
              timeoutMs: 30000,
              fetch(url, init) {
                const body = String(init.body);
                if (JSON.parse(body).model !== name || settle || lifetime.aborted)
                  throw Error('Запрос вне условий опыта.');
                const margin = name === 'hy4-flash' ? 512 + request.messages.length * 32 : 256;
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
      if ([...caps.values()].some((b) => b.totals().stopped))
        throw Error('Неизвестный расход или исчерпан предел опыта.');
      return {
        model,
        client: client(model),
        auxiliaryClient: client(haiku),
        ...(mode === 'hy4-flash' && { delegationClient: client(mode) }),
      };
    };
    const samples = compareModels
      ? await compareDelegationVariants((scene, variant) =>
          compareCase(
            scene,
            variant === 'direct' ? 'direct' : 'trial',
            clientsFor(variant),
            variant,
          ),
        )
      : await runDelegationComparison((scene, mode) => compareCase(scene, mode, clientsFor(mode)));
    const report = delegationReport(samples, 'model');
    await writeLocalJson(path, {
      model,
      auxiliary: haiku,
      budget,
      consumption: Object.fromEntries([...caps].map(([k, v]) => [k, v.totals()])),
      ...report,
      ...(compareModels && {
        comparisons: delegationVariants.slice(1).map((variant) => ({
          variant,
          ...delegationReport(
            samples.filter((s) => s.variant === 'direct' || s.variant === variant),
            'model',
          ),
        })),
        eligibleForReview: false,
        improvements: [],
      }),
    });
    expect(report.rows.every((r) => r.delivered <= 1 && !r.unknown)).toBe(true);
  },
  25 * 60 * 1000,
);
