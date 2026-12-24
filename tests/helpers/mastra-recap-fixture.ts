import { memoryObserver } from '../../src/app/mastra/memory';
import { memoryStore } from '../../src/storage/memory-evidence';
import { openMastra } from '../../src/app/mastra/runtime';
import { recapExecutor } from '../../src/app/mastra/recap';
import { serviceWindow } from '../../src/app/auxiliary-input-meter';
import { localDay } from '../../src/core/chat-summaries/calendar';
import { recap } from '../../src/core/chat-summaries/recap';
import { summaryEngine, type SummaryRun } from '../../src/core/chat-summaries/worker';
import { openStorage } from '../../src/storage/index';
import { chatSummaryStore } from '../../src/storage/chat-summary-store';
import { lifecycleBackend } from '../../src/storage/lifecycle-store';
import { scopeFor } from './connection-scope';

export const day = localDay(Date.UTC(2026, 11, 5, 9), 'Europe/Moscow');
export type Packet = {
  rows: [number, string, string, string, number][];
  notes: { facts: [number, string, ...number[]][] }[];
};
export async function recapFixture() {
  const storage = await openStorage(':memory:');
  const runtime = await openMastra();
  const processPart = recapExecutor(runtime, storage);
  const scope = scopeFor(storage, 'vk:2000000201');
  await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 1 });
  const life = lifecycleBackend(storage);
  const store = chatSummaryStore(storage, 'recap');
  const engine = summaryEngine(store, 250);
  const packets: Packet[] = [];
  const instructions: string[] = [];
  let cutoff = 0;
  function append(n: number, conversation?: (id: number) => string) {
    life.transaction(scope, (db) => {
      const insert =
        db.prepare(`INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
          VALUES(?,?,?,?, 'user',?,?)`);
      const rows = new Map([
        [6, 'Зал А.'],
        [14, 'Принесу ключ.'],
        [256, 'Исправление. Нужен зал Б.'],
      ]);
      for (let i = 0; i < n; i++) {
        const id = ++cutoff;
        insert.run(
          scope.chatId,
          String(id),
          id === 14 ? 'vk:2' : 'vk:1',
          id === 14 ? 'Ира' : 'Саша',
          conversation?.(id) ?? rows.get(id) ?? 'Обсуждение ' + id,
          day.from + id,
        );
      }
    });
  }
  function run(answer: (data: Packet) => unknown): SummaryRun {
    return {
      scope,
      cutoff,
      processPart,
      observe: memoryObserver(storage),
      current: () => true,
      adaptive: { ...serviceWindow(1000000), remaining: () => 1500000 },
      compression: {
        inputLimit: 999999,
        outputLimit: 384000,
        signal: new AbortController().signal,
        sessionId: 'test',
        async invoke(request, current, meta) {
          if (!current?.()) throw Error('stale');
          meta?.sent();
          const packet = JSON.parse(request.messages[0]!.text!) as Packet;
          packets.push(packet);
          instructions.push(request.system);
          const value = answer(packet);
          return {
            kind: 'complete',
            text: typeof value === 'string' ? value : JSON.stringify(value),
            usage: { input: 23, output: 7 },
          };
        },
      },
    };
  }
  const direct = (answer: (data: Packet) => unknown) =>
    recap(engine, store, { ...run(answer), beforeRaw: async () => {} }, day);
  return {
    store,
    scope,
    life,
    memory: memoryStore(storage),
    packets,
    instructions,
    storage,
    append,
    direct,
    run,
    engine,
    async close() {
      await runtime.shutdown();
      await storage.close();
    },
  };
}
