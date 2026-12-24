import { onTestFinished, expect, test, vi } from 'vitest';
import { open, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { openMastra } from '../src/app/mastra/runtime';
import { createModelClient } from '../src/app/mastra/model';
import { evaluateChatSummary, summaryFactChecks } from '../src/evals/chat-summaries';
import { summaryPromptVersion } from '../src/core/chat-summaries/compress';
import { estimateRequestInput } from '../src/core/context/budget';
import { chat, fixture } from './helpers/application-response-fixture';
import { denseRecapDate, seedDenseRecapDay } from './helpers/dense-recap-day';

test.skipIf(process.env.RUN_SUMMARY_GO !== '1')(
  'Haiku сохраняет выбор зала, автора обещания и исправленную дату',
  async () => {
    const apiKey = process.env.OPENCODE_API_KEY,
      path = process.env.SUMMARY_EVAL_REPORT;
    if (!apiKey || !path) throw Error('Требуются ключ Go и путь нового отчёта.');
    const model = 'deepseek-v4.1-flash';
    const runtime = await openMastra();
    onTestFinished(async () => {
      await runtime.shutdown();
    });
    const client = createModelClient(runtime, { model, apiKey, provider: 'opencode' }, 'recap');
    const attempts: { kind: string; input: number | null; output: number | null }[] = [];
    const result = await evaluateChatSummary(
      {
        async complete(request) {
          const response = await client.complete(request);
          attempts.push({
            kind: response.kind,
            input: 'usage' in response ? response.usage.input : null,
            output: 'usage' in response ? response.usage.output : null,
          });
          return response;
        },
      },
      AbortSignal.timeout(100000),
    ).catch((error: unknown) => ({
      passed: false,
      prompt: summaryPromptVersion,
      failure: error instanceof Error ? error.message : 'unavailable',
    }));
    await writeFile(path, JSON.stringify({ model, attempts, ...result }, null, 2), {
      flag: 'wx',
      mode: 0o600,
    });
    expect(result.passed).toBe(true);
  },
  110000,
);

for (const background of [false, true]) {
  const flag = background ? 'RUN_RECAP_BACKGROUND' : 'RUN_RECAP_COMPARISON';
  test.skipIf(process.env[flag] !== '1')(
    background
      ? 'Haiku готовит плотный день в фоне и отдаёт готовый пересказ'
      : 'Haiku пересказывает плотный день через приложение и повторяет готовый итог из кеша',
    async () => {
      const path = background
        ? process.env.RECAP_BACKGROUND_REPORT
        : process.env.RECAP_COMPARISON_REPORT;
      const apiKey = process.env.OPENCODE_API_KEY;
      if (!path || !apiKey) throw Error('Укажите ключ Go и путь нового отчёта сравнения.');
      const model = 'deepseek-v4.1-flash';
      const modelContextTokens = 16384;
      const runtime = await openMastra();
      onTestFinished(async () => {
        await runtime.shutdown();
      });
      const client = createModelClient(runtime, { provider: 'opencode', apiKey, model }, 'recap');
      const attempts: {
        limit: number;
        estimatedInput: number;
        kind: string;
        input: number | null;
        output: number | null;
      }[] = [];
      const report = await open(path, 'wx', 0o600);
      try {
        const f = await fixture({
          startAt: denseRecapDate,
          modelContextTokens,
          model,
          summaryIntervalMs: background ? 200 : 300000,
        });
        try {
          seedDenseRecapDay(f.db, chat);
          let sent = 0;
          f.complete.mockImplementation(async (request) => {
            if (++sent > 64) throw Error('Исчерпан предел прогона из 64 вызовов.');
            const result = await client.complete(request);
            attempts.push({
              limit: request.maxOutputTokens,
              estimatedInput: estimateRequestInput(request),
              kind: result.kind,
              input: 'usage' in result ? result.usage.input : null,
              output: 'usage' in result ? result.usage.output : null,
            });
            return result;
          });
          const question = '[club314|Пенёк] Что обсуждали вчера?';
          const started = performance.now();
          let outcome: string | null = null;
          let text: string;
          if (background) {
            const result = f.db
              .prepare(
                "SELECT text FROM chat_summaries WHERE chat_id=? AND level='day' AND source_count=1430 AND text IS NOT NULL",
              )
              .pluck();
            await vi.waitFor(() => expect(result.get(chat)).toEqual(expect.any(String)), {
              timeout: 210000,
              interval: 50,
            });
            text = result.get(chat) as string;
            expect(f.sends).toHaveLength(0);
            outcome = 'complete';
          } else {
            const trace = await f.trace(f.submit(question), 135000);
            outcome = trace.payload.resultKind ?? null;
            text = f.sends
              .filter((row) => row.text !== 'собираю, минутку')
              .map((row) => row.text)
              .join('\n');
            expect(f.sends.map((row) => row.text)).toEqual([text]);
          }
          const elapsedMs = Math.round(performance.now() - started);
          const preparationCalls = attempts.length;
          const checks = summaryFactChecks(text);
          let cachedCalls: number | null = null;
          let cachedMs: number | null = null;
          if (outcome === 'complete') {
            const before = f.sends.length;
            const warmStart = performance.now();
            await f.trace(f.submit(question));
            cachedMs = Math.round(performance.now() - warmStart);
            cachedCalls = attempts.length - preparationCalls;
            expect(
              f.sends
                .slice(before)
                .map((row) => row.text)
                .join('\n'),
            ).toBe(text);
          }
          await report.writeFile(
            JSON.stringify(
              {
                model,
                revision: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
                sourceDigest: createHash('sha256')
                  .update(
                    (
                      await Promise.all(
                        [
                          'src/core/chat-summaries/compress.ts',
                          'src/core/chat-summaries/worker.ts',
                          'src/core/chat-summaries/recap.ts',
                          'src/app/chat-summaries.ts',
                          'src/storage/chat-summary-store.ts',
                        ].map((file) => readFile(file, 'utf8')),
                      )
                    ).join('\n'),
                  )
                  .digest('hex'),
                prompt: summaryPromptVersion,
                modelContextTokens,
                fragmentSize: 250,
                messages: 1430,
                meaningful: 1202,
                elapsedMs,
                cachedMs,
                ...(background
                  ? { backgroundCalls: preparationCalls }
                  : { coldCalls: preparationCalls }),
                cachedCalls,
                attempts,
                checks,
                outcome,
                text,
              },
              null,
              2,
            ),
          );
          expect(outcome).toBe('complete');
          expect(cachedCalls).toBe(0);
          expect(checks.every((check) => check.matches)).toBe(true);
          expect(
            attempts.every((attempt) => attempt.input !== null && attempt.output !== null),
          ).toBe(true);
        } finally {
          await f.close();
        }
      } finally {
        await report.close();
      }
    },
    background ? 220000 : 145000,
  );
}
