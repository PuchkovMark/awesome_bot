import { expect, test } from 'vitest';
import { resolve } from 'node:path';
import { localHistoryEncoder } from '../src/embeddings/e5';
import { hybridHistory } from '../src/storage/hybrid-history';
import { semanticFixture } from './helpers/semantic-history';
import {
  calibration,
  control,
  exactCases,
  absent,
  longCase,
} from './helpers/semantic-history-cases';

test.skipIf(process.env.RUN_HISTORY_E5 !== '1')(
  'качество русскоязычного поиска с локальной E5',
  async () => {
    const f = await semanticFixture();
    const encoder = localHistoryEncoder(
      resolve(process.env.HISTORY_MODEL_PATH || '.awesome-models/e5'),
    );
    try {
      const samples = [...calibration, ...control, ...exactCases, longCase];
      const ids = await Promise.all(samples.map(([, text]) => f.append(text!)));
      await f.append('Договорились.', '1');
      await f.append(
        'Нет, занятие отменили. Другого дня пока нет.',
        String(calibration.length + 19),
      );
      await f.drain(encoder);
      const stand = process.env.HISTORY_CALIBRATE === '1';
      const cases = stand
        ? calibration
        : [...control, ...exactCases, longCase, ...absent.map((q) => [q, ''])];
      const vectors = await encoder.encode(
        'query',
        cases.map((row) => row[0]!),
      );
      let literal = 0,
        hybrid = 0,
        negative = 0;
      for (const [i, [query, source]] of cases.entries()) {
        const q = { kind: 'search' as const, query: query!, limit: 5, cutoffId: 999 };
        const result = hybridHistory(f.storage, f.scope, q, vectors[i]);
        expect(result.coverage).toBe('complete');
        const index = samples.findIndex((row) => row[1] === source);
        const top = result.hits.map((h) => h.message.id);
        if (!source) {
          expect(top, query).toHaveLength(0);
          negative++;
          continue;
        }
        const id = ids[index]!;
        if (
          exactCases.some(([exact]) => exact === query) ||
          query === control[0][0] ||
          query === longCase[0]
        )
          expect(top, query).toContain(id);
        if (query === longCase[0])
          expect(result.hits.find((h) => h.message.id === id)?.message.text).toContain(
            'Орбита Киля',
          );
        if (f.storage.contextMessages.history(f.scope, q).rows.some((r) => r.id === id)) literal++;
        if (top.includes(id)) hybrid++;
      }
      await import('node:fs/promises').then(({ writeFile }) =>
        process.env.HISTORY_METRICS
          ? writeFile(
              process.env.HISTORY_METRICS,
              JSON.stringify({
                set: stand ? 'calibration' : 'control',
                questions: cases.length,
                literal,
                hybrid,
                empty: negative,
              }) + '\n',
              { flag: 'wx' },
            )
          : undefined,
      );
      expect(hybrid).toBeGreaterThan(literal);
    } finally {
      await encoder.close();
      await f.storage.close();
    }
  },
  180000,
);
