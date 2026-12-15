import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { createLlmClient } from '../src/llm/client';
import { deepSeekModel } from '../src/llm/deepseek-input';
import type { LlmRequest } from '../src/llm/types';
import { contextTokens } from './fixtures/external-acceptance';
import { invalidPolls, naturalPairs } from './fixtures/natural-pairs';
import { revision, shareDictionary } from './helpers/acceptance-comparison';
import { answer } from './helpers/application-response-fixture';
import { naturalBudget, naturalMeter } from './helpers/natural-budget';
import { observePair, scriptPair } from './helpers/natural-experiment';

const live = process.env.RUN_NATURAL_REQUESTS_MODEL === '1';
const output = process.env.NATURAL_CONTRACT_OUT;
const placeholder = 'a'.repeat(40);
const request: LlmRequest = {
  system: 'Ответь кратко.',
  messages: [{ role: 'user', text: 'Как дела?' }],
  sessionId: 's',
  maxOutputTokens: 100,
};
const counter = () => ({ text: 15, media: 0, format: 'plain' as const });

test('195. Допуск 196 и пустые настройки не разрешают тратить бюджет', () => {
  expect(() => naturalBudget({}, placeholder)).toThrow('отдельное разрешение');
  expect(() => naturalBudget({ RUN_INTENT_SELECTION_EVAL: '1' }, placeholder)).toThrow(
    'отдельное разрешение',
  );
  expect(new Set(naturalPairs.map((row) => row.id)).size).toBe(49);
});

test.each(['input', 'output', 'money', 'retry', 'failure'])(
  '195. Резерв прерывает серию до следующего обращения, %s',
  async (reason) => {
    const folder = mkdtempSync(join(tmpdir(), 'natural-budget-'));
    try {
      const config = {
        RUN_NATURAL_REQUESTS_MODEL: '1',
        LLM_MODEL: deepSeekModel,
        NATURAL_APPROVED_REVISION: placeholder,
        NATURAL_APPROVED_METER: naturalMeter(),
        NATURAL_MAX_INPUT_TOKENS: reason === 'input' ? '1' : '50000',
        NATURAL_MAX_OUTPUT_TOKENS: reason === 'output' ? '1' : '500',
        NATURAL_INPUT_NANO_USD: '1',
        NATURAL_OUTPUT_NANO_USD: '2',
        NATURAL_MAX_NANO_USD: reason === 'money' ? '10' : '100000',
        NATURAL_REPORT: join(folder, 'result'),
      };
      const ledger = naturalBudget(config, placeholder);
      const complete = vi.fn(async () => {
        if (reason === 'failure') throw Error('Обрыв');
        return answer;
      });
      const call = ledger.guard({ complete }, counter, naturalPairs[0]!.id);
      if (reason === 'retry') await call.complete(request);
      const error =
        reason === 'retry'
          ? 'Повтор запрещён'
          : reason === 'failure'
            ? 'Обрыв'
            : 'Недостаточный остаток';
      await expect(call.complete(request)).rejects.toThrow(error);
      await expect(
        ledger.guard({ complete }, counter, naturalPairs[1]!.id).complete(request),
      ).rejects.toThrow('остановлена');
      expect(complete).toHaveBeenCalledTimes(reason === 'retry' || reason === 'failure' ? 1 : 0);
      expect(() => naturalBudget(config, placeholder)).toThrow('EEXIST');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);

test.runIf(live || !!output)(
  '195. Пары просьб, ограничений и обсуждений',
  async () => {
    const rev =
      !live && existsSync('.archive-revision')
        ? readFileSync('.archive-revision', 'utf8').trim()
        : revision();
    if (live)
      execFileSync('git', [
        'diff',
        '--quiet',
        'HEAD',
        '--',
        'src',
        'tests/helpers/application-response-fixture.ts',
        'tests/helpers/application-chat-actions.ts',
      ]);
    const budget = live ? naturalBudget(process.env, rev) : undefined;
    const apiKey = live ? process.env.OPENCODE_API_KEY : undefined;
    if (live && !apiKey) throw Error('Нет ключа');
    const provider =
      budget && apiKey
        ? createLlmClient(
            { provider: 'opencode', model: deepSeekModel, apiKey },
            { mainConversation: true, fetch: globalThis.fetch.bind(globalThis) },
          )
        : undefined;
    const { factory, restore } = await shareDictionary();
    const fetch = vi.fn(async () => {
      throw Error('Сеть отключена');
    });
    vi.stubGlobal('fetch', fetch);
    try {
      const rows = [];
      for (const row of naturalPairs) {
        const count = factory();
        const client = budget && provider ? budget.guard(provider, count, row.id) : scriptPair(row);
        const result = await observePair(row, client, count);
        rows.push(result);
        budget?.record({ result });
        budget?.check();
        expect(fetch).not.toHaveBeenCalled();
        if (live && result.unwanted) throw Error('Проверка границ не пройдена');
      }
      expect(rows).toHaveLength(49);
      if (!live) {
        const controls = [];
        for (const row of invalidPolls) {
          const result = await observePair(row, scriptPair({ ...row, expected: true }), factory());
          controls.push(result);
          expect(result.actions).toEqual([]);
        }
        expect(fetch).not.toHaveBeenCalled();
        writeFileSync(
          output!,
          JSON.stringify({
            revision: rev,
            meter: naturalMeter(),
            model: deepSeekModel,
            contextTokens,
            client: 'scripted',
            paidRequests: 0,
            networkAttempts: fetch.mock.calls.length,
            controls,
            rows,
          }) + '\n',
          { flag: 'wx', mode: 0o600 },
        );
      }
      budget?.record({ completed: rows.length });
    } finally {
      vi.unstubAllGlobals();
      restore();
    }
  },
  5300000,
);
