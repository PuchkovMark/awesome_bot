import {
  compressTexts,
  summarizeMessages,
  summaryPromptVersion,
  type Compression,
} from '../core/chat-summaries/compress';
import type { LlmClient } from '../llm/types';
import { estimateRequestInput } from '../core/context/budget';

import { chatSummaryCase } from './scenarios';
export async function evaluateChatSummary(client: LlmClient, signal: AbortSignal) {
  let calls = 0,
    maxInput = 0;
  const host: Compression = {
    signal,
    sessionId: 'a'.repeat(64),
    inputLimit: 4000,
    outputLimit: 512,
    async invoke(request) {
      if (calls >= 6 || estimateRequestInput(request) > 4000 || request.maxOutputTokens > 512)
        throw Error('Превышение бюджета оценки');
      calls++;
      maxInput = Math.max(maxInput, estimateRequestInput(request));
      return client.complete(request);
    },
  };
  const fragments: string[] = [];
  for (const [author, text] of chatSummaryCase.facts) {
    fragments.push(
      await summarizeMessages(
        [{ author, text, timestamp: Date.UTC(2026, 10, 23, 12) }],
        'UTC',
        host,
      ),
    );
  }
  const text = await compressTexts(fragments, host);
  const passed = summaryFactChecks(text).every((check) => check.matches);
  return { passed, text, calls, maxInput, prompt: summaryPromptVersion };
}

export function summaryFactChecks(text: string) {
  const clean = text
    .replace(/[*_]/gu, '')
    .replace(/\b(\d{1,2})[./-]11(?:[./-]\d{4})?\b/gu, '$1 ноября')
    .toLocaleLowerCase('ru')
    .replace(/ё/gu, 'е');
  const datesDisputed =
    /дат[ау][^.!?\n]{0,32}(?:противоречив|спорн|не (?:ясна|подтверждена|определена)|(?:стоит|нужно|следует) (?:уточнить|сверить|проверить))/u.test(
      clean,
    );
  const roomUndecided =
    /(?:рассматрива|обсужда)\p{L}*[^.!?\n]{0,40}зал\s+[«"]?б[^.!?\n]{0,70}решени\p{L}*[^.!?\n]{0,16}нет/u.test(
      clean,
    );
  return [
    {
      id: 'meeting-room',
      matches:
        !roomUndecided &&
        /зал(?:е|а)?\s+[«"]?б/u.test(clean.replace(/ключ(?:а|и)?\s+от\s+зала\s+[«"]?б/gu, '')),
    },
    {
      id: 'key-promise-author',
      matches:
        /(?:ира|ирина)(?!\p{L})[^.!?\n]{0,110}?(?:принес|прин[её]сти|возьм|возмет)[^.!?\n]{0,36}ключ/u.test(
          clean,
        ),
    },
    {
      id: 'corrected-date',
      matches:
        /(?:на\s+|(?:встреч\p{L}*|дат[ау])[^.!?\n]{0,50}?)28\s+ноября|28\s+ноября[^.!?\n]{0,36}(?:пройдет|состоится)\s+встреч/u.test(
          clean,
        ) &&
        !datesDisputed &&
        !/(?:с\s+28(?:\s+ноября)?\s+на\s+27|(?:перенес\p{L}* на|теперь|итоговая дата)\s+27(?:\s+ноября|[./-]11))/u.test(
          clean,
        ),
    },
  ];
}

/** Одинаковые наборы входа сравниваются по квитанциям. Примерные байты
 * безопасной оценки нельзя подставлять в стоимость реальной генерации. */
export type RecapSample = {
  readonly mode: 'haiku' | 'haiku-minimal' | 'hy4-flash';
  readonly period: 'fragment' | 'day' | 'week';
  readonly sourceCount: number;
  readonly sourceBytes: number;
  readonly resultBytes: number;
  readonly complete: boolean;
  readonly missingFacts: readonly string[];
  readonly elapsedMs: number;
  readonly attempts: readonly { input: number | null; output: number | null }[];
};
export function recapReport(samples: readonly RecapSample[], origin: 'fixture' | 'provider') {
  const rows = samples.map((sample) => {
    const totals = sample.attempts.reduce<{
      input: number;
      output: number;
      usd: number;
      unknown: number;
    }>(
      (result, usage) => {
        if (usage.input === null || usage.output === null) result.unknown++;
        const input = usage.input ?? 0;
        const output = usage.output ?? 0;
        // Каталог от 16 декабря 2026 года. Порог Haiku применяется к одному вызову.
        const [inRate, outRate]: [number, number] =
          sample.mode === 'hy4-flash' ? [0.07, 0.281] : input > 100_000 ? [0.5, 2.5] : [0.1, 0.5];
        result.input += input;
        result.output += output;
        result.usd += (input * inRate + output * outRate) / 1_000_000;
        return result;
      },
      { input: 0, output: 0, usd: 0, unknown: 0 },
    );
    const valid =
      sample.complete &&
      sample.resultBytes > 0 &&
      sample.sourceBytes > 0 &&
      sample.sourceCount > 0 &&
      !sample.missingFacts.length;
    const priced = origin === 'provider' && valid && !totals.unknown && sample.attempts.length > 0;
    return {
      mode: sample.mode,
      period: sample.period,
      origin,
      sourceCount: sample.sourceCount,
      sourceBytes: sample.sourceBytes,
      resultBytes: sample.resultBytes,
      ratio: valid ? sample.resultBytes / sample.sourceBytes : null,
      complete: sample.complete,
      missingFacts: sample.missingFacts,
      elapsedMs: sample.elapsedMs,
      calls: sample.attempts.length,
      input: totals.input,
      output: totals.output,
      unknown: totals.unknown,
      usdPerThousand: priced ? (totals.usd * 1000) / sample.sourceCount : null,
    };
  });
  const byGroup = new Map<string, number[]>();
  for (const row of rows) {
    if (row.ratio === null) continue;
    const group = row.mode + '/' + row.period;
    if (!byGroup.has(group)) byGroup.set(group, []);
    byGroup.get(group)!.push(row.elapsedMs);
  }
  const latency = [...byGroup].map(([group, times]) => {
    times.sort((a, b) => a - b);
    const n = times.length;
    return {
      group,
      n,
      medianMs: (times[Math.floor((n - 1) / 2)]! + times[Math.floor(n / 2)]!) / 2,
      p95Ms: times[Math.ceil(0.95 * n) - 1]!,
    };
  });
  return { rows, latency };
}
