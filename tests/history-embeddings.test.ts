import { control } from './helpers/semantic-history-cases';
import { semanticFixture } from './helpers/semantic-history';
import { storageFixture } from './helpers/storage-fixture';
import { scopeFor } from './helpers/connection-scope';
import { semanticHistoryStore } from '../src/storage/semantic-history-store';
import { hybridHistory } from '../src/storage/hybrid-history';
import { openStorage } from '../src/storage/index';
import { expect, test } from 'vitest';
import { resolve } from 'node:path';
import { localHistoryEncoder } from '../src/embeddings/e5';

test('пустая очередь и закрытие обработчика E5', async () => {
  const encoder = localHistoryEncoder('/missing-history-model');
  expect(await encoder.encode('passage', [])).toEqual([]);
  await expect(encoder.encode('query', ['Вопрос'])).rejects.toThrow('history_model_unavailable');
  await encoder.close();
  await expect(encoder.encode('query', ['Вопрос'])).rejects.toThrow();
});
test.skipIf(process.env.RUN_HISTORY_E5 !== '1')(
  'локальная E5 выдаёт нормализованный воспроизводимый вектор и учитывает конец сообщения',
  async () => {
    const encoder = localHistoryEncoder(
      resolve(process.env.HISTORY_MODEL_PATH || '.awesome-models/e5'),
    );
    try {
      const same = 'Где мы встретимся перед концертом?';
      const [a] = await encoder.encode('query', [same]);
      const [again] = await encoder.encode('query', [same]);
      expect(a!.length).toBe(384);
      expect(Math.hypot(...a!)).toBeCloseTo(1, 5);
      expect(Array.from(a!)).toEqual(Array.from(again!));
      const prefix = 'Поездка в воскресенье. '.repeat(200);
      const [p, longer, changed] = await encoder.encode('passage', [
        same,
        prefix,
        prefix + ' Решили встретиться у северного входа.'.repeat(75),
      ]);
      expect(Array.from(p!)).not.toEqual(Array.from(a!));
      expect(Array.from(longer!)).not.toEqual(Array.from(changed!));
    } finally {
      await encoder.close();
    }
  },
  120000,
);

test.skipIf(process.env.RUN_HISTORY_E5 !== '1')(
  'реальная E5 находит старое, поступившее при обходе и добавленное после перезапуска',
  async () => {
    const files = storageFixture();
    const f = await semanticFixture(files.path);
    let storage = f.storage;
    const encoder = localHistoryEncoder(
      resolve(process.env.HISTORY_MODEL_PATH || '.awesome-models/e5'),
    );
    try {
      const samples = [control[0], control[2], control[13]] as const;
      const ids = [await f.append(samples[0][1])];
      for (let n = 0; n < 64; n++) await f.append('Расставили книги на полках. Экземпляр ' + n);
      f.store.prepare(f.scope);
      const first = f.store.take(f.scope, false)!;
      const encoding = encoder.encode(
        'passage',
        first.rows.map((r) => r.text),
      );
      ids.push(await f.append(samples[1][1]));
      f.store.finish(f.scope, first, await encoding);
      await storage.close();
      storage = await openStorage(files.path);
      const scope = scopeFor(storage, 'test:room'),
        store = semanticHistoryStore(storage);
      async function drain() {
        let batch;
        while ((batch = store.take(scope, true, Date.now() + 60001)))
          store.finish(
            scope,
            batch,
            await encoder.encode(
              'passage',
              batch.rows.map((r) => r.text),
            ),
          );
      }
      await drain();
      ids.push(
        (
          await storage.messages.append(scope, {
            chatId: scope.chatId,
            userId: 'test:user',
            authorName: 'Даша',
            role: 'user',
            text: samples[2][1],
            messageId: 'после',
            timestamp: 200,
          })
        ).id,
      );
      await drain();
      for (const [i, [query]] of samples.entries()) {
        const result = hybridHistory(
          storage,
          scope,
          { kind: 'search', cutoffId: 999, query, limit: 5 },
          (await encoder.encode('query', [query]))[0],
        );
        expect(result.coverage).toBe('complete');
        expect(
          result.hits.map((r) => r.message.id),
          query,
        ).toContain(ids[i]);
      }
    } finally {
      await encoder.close();
      await storage.close();
      files.cleanup();
    }
  },
  120000,
);
