import { cpus } from 'node:os';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { localHistoryEncoder, embeddingVersion } from '../../src/embeddings/e5';
import { applicationSemanticHistory } from '../../src/app/semantic-history';
import { formatHybrid } from '../../src/tools/history-hybrid';
import { createHistoryFormatter } from '../../src/core/context/format';
import { toolMessageInputCost } from '../../src/core/context/budget';
import { semanticFixture } from '../helpers/semantic-history';
import { control } from '../helpers/semantic-history-cases';

test.skipIf(process.env.RUN_HISTORY_E5 !== '1')(
  'задержка гибридного поиска при 10000 сообщениях на CPU',
  async () => {
    const f = await semanticFixture();
    const encoder = localHistoryEncoder(
      resolve(process.env.HISTORY_MODEL_PATH || '.awesome-models/e5'),
    );
    try {
      for (let n = 0; n < 10000; n++)
        await f.append(control[n % control.length]![1] + ' Запись ' + n);
      const begin = performance.now();
      await f.drain(encoder);
      const indexMs = Math.round(performance.now() - begin);
      const worker = applicationSemanticHistory(
        f.storage,
        encoder,
        'test',
        new AbortController().signal,
      );
      const formatter = createHistoryFormatter(true, 'UTC');
      async function measure(busy: boolean) {
        const samples: number[] = [];
        for (let n = 0; n < 20; n++) {
          if (busy) for (let j = 0; j < 32; j++) await f.append('Свежая реплика ' + j);
          const background = busy ? f.drain(encoder) : undefined;
          const start = performance.now();
          const result = await worker.search(f.scope, {
            kind: 'search',
            limit: 40,
            cutoffId: 10001,
            query: control[n]![0],
          });
          const reply = formatHybrid(
            result,
            formatter,
            40,
            null,
            null,
            (text) => toolMessageInputCost('bench', text) <= 2048,
          );
          samples.push(performance.now() - start);
          expect(toolMessageInputCost('bench', reply.text)).toBeLessThanOrEqual(2048);
          expect(JSON.parse(reply.text).messages.length).toBeLessThanOrEqual(40);
          await background;
        }
        samples.sort((a, b) => a - b);
        return { p50: Math.round(samples[9]!), p95: Math.round(samples[18]!) };
      }
      const idle = await measure(false),
        busy = await measure(true);
      await import('node:fs/promises').then(({ writeFile }) =>
        process.env.HISTORY_METRICS
          ? writeFile(
              process.env.HISTORY_METRICS,
              JSON.stringify({
                cpu: cpus()[0]?.model,
                embeddingVersion,
                messages: 10000,
                indexMs,
                idle,
                busy,
              }) + '\n',
              { flag: 'wx' },
            )
          : undefined,
      );
    } finally {
      await encoder.close();
      await f.storage.close();
    }
  },
  1800000,
);
