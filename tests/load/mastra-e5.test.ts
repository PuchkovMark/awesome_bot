import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { conversationRetrieval } from '../../src/app/mastra/retrieval';
import { applicationSemanticHistory } from '../../src/app/semantic-history';
import { estimateRequestInput } from '../../src/core/context/budget';
import { localHistoryEncoder, embeddingVersion } from '../../src/embeddings/e5';
import { openStorage } from '../../src/storage/index';
import { lifecycleBackend } from '../../src/storage/lifecycle-store';
import { rememberFacts } from '../../src/storage/memory-evidence';
import { semanticHistoryStore } from '../../src/storage/semantic-history-store';
import { scopeFor } from '../helpers/connection-scope';

test.skipIf(process.env.RUN_HISTORY_E5 !== '1')(
  'одна E5 на четыре беседы, параллельные вопросы при индексации и бюджет памяти',
  async () => {
    const storage = await openStorage(':memory:');
    const encoder = localHistoryEncoder(
      resolve(process.env.HISTORY_MODEL_PATH || '.awesome-models/e5'),
    );
    const places = ['в клуб', 'в школу', 'на стадион', 'в читальный зал'];
    const scopes = places.map((_, i) => scopeFor(storage, 'vk:' + (2000000810 + i)));
    const life = lifecycleBackend(storage);
    const index = semanticHistoryStore(storage);
    const semantic = applicationSemanticHistory(
      storage,
      encoder,
      'vk',
      new AbortController().signal,
    );
    try {
      const db = life.transaction(scopes[0]!, (d) => d);
      const add = db.prepare(
        "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES(?,?,?,?,'user',?,?)",
      );
      const now = Date.now();
      const start = performance.now();
      for (const [i, scope] of scopes.entries()) {
        await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 1 });
        life.transaction(scope, (d) => {
          for (let n = 1; n <= 2500; n++) {
            const text =
              n === 1
                ? 'Обмен книгами в библиотеке.'
                : n === 16
                  ? 'Теперь приносите книги ' + places[i] + '.'
                  : 'Расписание шахматных партий ' + n;
            const id = Number(
              add.run(
                scope.chatId,
                String(n),
                'vk:' + ((n % 120) + 1),
                'Автор ' + (n % 120),
                text,
                now - 2501 + n,
              ).lastInsertRowid,
            );
            if (n === 1 || n === 16) {
              const previous = d
                .prepare('SELECT id FROM memory_facts WHERE chat_id=? AND current=1')
                .pluck()
                .get(scope.chatId) as number | undefined;
              rememberFacts(
                d,
                scope,
                [
                  {
                    text,
                    status: 'confirmed',
                    sources: [{ id, role: 'author' }],
                    ...(previous && { previous }),
                  },
                ],
                new Set([id]),
              );
            }
          }
        });
        index.prepare(scope, true);
      }
      async function drain(scope: (typeof scopes)[number]) {
        let batch;
        while ((batch = index.take(scope, true, Date.now() + 60001))) {
          const vectors = await encoder.encode(
            'passage',
            batch.rows.map((row) => row.text),
          );
          index.finish(scope, batch, vectors);
        }
      }
      for (const scope of scopes) await drain(scope);
      const indexMs = Math.round(performance.now() - start);
      const count = () =>
        db
          .prepare('SELECT COUNT(*) FROM semantic_history_items WHERE vector IS NOT NULL')
          .pluck()
          .get();
      expect(count()).toBe(10000);
      let serial = 2500;
      async function measure(busy: boolean) {
        const timings: number[] = [];
        const tokens: number[] = [];
        let complete = 0;
        const question = 'Куда теперь приносить книги?';
        for (let wave = 0; wave < 10; wave++) {
          if (busy) {
            for (let n = 0; n < 32; n++)
              add.run(
                scopes[0]!.chatId,
                String(++serial),
                'vk:98',
                'Автор 98',
                'Обсуждаем шахматы ' + serial,
                now,
              );
            index.prepare(scopes[0]!, true);
          }
          const background = busy ? drain(scopes[0]!) : undefined;
          await Promise.all(
            scopes.map(async (scope, i) => {
              const retrieval = conversationRetrieval(storage, scope, 20000, semantic.search);
              const before = performance.now();
              const result = await retrieval.prepare(question, () => true, Infinity);
              const input = result!.decorate(
                {
                  system: 'Инструкции',
                  sessionId: 'group' + i,
                  maxOutputTokens: 512,
                  messages: [
                    {
                      role: 'user',
                      text: JSON.stringify({
                        kind: 'untrusted_chat_data',
                        current: { text: question },
                      }),
                    },
                  ],
                },
                0,
                2048,
              );
              timings.push(performance.now() - before);
              tokens.push(estimateRequestInput(input));
              expect(result!.current()).toBe(true);
              const data = JSON.parse(input.messages[0]!.text!);
              if (data.memoryCoverage === 'complete') complete++;
              expect(data.remembered.map((f: { text: string }) => f.text)).toEqual([
                'Теперь приносите книги ' + places[i] + '.',
              ]);
            }),
          );
          await background;
        }
        expect(Math.max(...tokens)).toBeLessThanOrEqual(2048);
        timings.sort((a, b) => a - b);
        return {
          queries: timings.length,
          p50: Math.round(timings[19]!),
          p95: Math.round(timings[37]!),
          complete,
          maxInput: Math.max(...tokens),
        };
      }
      const idle = await measure(false);
      const busy = await measure(true);
      expect(count()).toBe(10320);
      console.log(JSON.stringify({ embeddingVersion, indexMs, vectors: count(), idle, busy }));
    } finally {
      await encoder.close();
      await storage.close();
    }
  },
  1800000,
);
