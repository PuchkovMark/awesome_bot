import { vi } from 'vitest';
import type { ChatId } from '../../src/contracts/index';
import type { Storage } from '../../src/storage/index';
import { lifecycleBackend } from '../../src/storage/lifecycle-store';
import { addChatMetrics } from '../../src/storage/chat-request-metrics-store';
import { tokenBudgetStore } from '../../src/storage/token-budget-store';
import { scopeFor } from './connection-scope';

export const reportTime = Date.UTC(2026, 11, 23, 12);
const day = 86_400_000;
export const largeGroup = 'vk:2000000051';
export const smallGroup = 'vk:2000000052';

export async function seedReport(storage: Storage, chatId: ChatId) {
  const large = chatId === largeGroup;
  const count = large ? 40207 : 8;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(reportTime - 11 * day);
  try {
    const scope = scopeFor(storage, chatId);
    await storage.chats.create(scope, {
      enabled: true,
      responseMode: 'normal',
      createdAt: Date.now(),
    });
    const ids: number[] = [];
    const covered = new Set<number>();
    const time = (index: number) => reportTime - (count - index) * (large ? 20000 : 7_200_000);
    const life = lifecycleBackend(storage);
    life.transaction(scope, (db) => {
      db.prepare("UPDATE chat_connections SET creator_id='vk:31' WHERE chat_id=?").run(chatId);
      db.prepare(
        `INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at)
        VALUES (?,'vk:31','creator',0),(?,'vk:32','explicit',0),(?,'vk:33','explicit',0)`,
      ).run(chatId, chatId, chatId);
      db.prepare("INSERT INTO bot_admin_revocations VALUES(?,'vk:33','vk:17',1)").run(chatId);
      const insert =
        db.prepare(`INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp,sender_bot)
        VALUES (?,?,'vk:31','Автор','user','Тест',?,0)`);
      for (let i = 0; i < count; i++)
        ids.push(Number(insert.run(chatId, String(i + 1), time(i)).lastInsertRowid));
      const summary =
        db.prepare(`INSERT INTO chat_summaries(chat_id,generation,level,timezone,starts_at,ends_at,fingerprint,last_id,source_count,text)
        VALUES (?,?,?,'UTC',?,?,'test',?,?,'Сводка')`);
      const source = db.prepare(
        'INSERT INTO chat_summary_sources(summary_id,message_id) VALUES (?,?)',
      );
      function add(level: 'fragment' | 'day' | 'rolling', first: number, size: number) {
        const end = first + size;
        const row = summary.run(
          chatId,
          scope.generation,
          level,
          time(first),
          time(end),
          ids[end - 1],
          size,
        );
        for (const id of ids.slice(first, end)) {
          source.run(row.lastInsertRowid, id);
          covered.add(id);
        }
      }
      // Первое сообщение до начала суток остаётся вне сводок обоих периодов.
      if (large) {
        for (let i = 1; i <= 40000; i += 200) add('fragment', i, 200);
        for (let i = 1; i <= 40000; i += 4000) add('day', i, 4000);
        for (const start of [1, 10001, 20001]) add('rolling', start, 10496);
      } else {
        add('fragment', 1, 3);
        add('day', 3, 3);
        add('rolling', 1, 6);
      }
      db.prepare("INSERT INTO summary_wait VALUES(?,?,'batch',?)").run(
        chatId,
        scope.generation,
        reportTime - 1,
      );
    });
    const budget = tokenBudgetStore(storage);
    for (const [key, at, input, output] of [
      ['earlier', reportTime - day, 11, 5],
      ['current', reportTime - 2000, 7, 0],
      ['partial', reportTime - 1000, 3, null],
    ] as const) {
      clock.mockReturnValue(at);
      life.transaction(scope, (db) =>
        addChatMetrics(db, scope, at, 'requests', {
          requests: 1,
          delivered: output === null ? 0 : 1,
        }),
      );
      if (!budget.reserve(scope, true, { key, input: 100, output: 50, purpose: 'direct' }, at))
        throw Error('Нет резерва');
      budget.meter(scope, key, { use: key === 'partial' ? 'recap' : 'mode' }).sent?.();
      budget.reconcile(scope, key, { input, output });
    }
    return {
      target: { chatId, generation: scope.generation },
      ids,
      time,
      expected: {
        ready: { fragment: large ? 200 : 1, day: large ? 10 : 1, rolling: large ? 3 : 1 },
        readyThrough: time(large ? 40001 : 7),
        reason: 'batch',
        pending: ids.filter((id) => !covered.has(id)).length,
      },
    };
  } finally {
    clock.mockRestore();
  }
}

export function reportTotals(period: 'today' | 'month') {
  const today = period === 'today';
  return {
    activity: { requests: today ? '2' : '3', delivered: today ? '1' : '2' },
    tokens: {
      input: today ? '10' : '21',
      output: today ? '0' : '5',
      unknownInput: '0',
      unknownOutput: '1',
    },
    rows: [
      {
        purpose: 'mode',
        attempts: today ? '1' : '2',
        input: today ? '7' : '18',
        output: today ? '0' : '5',
        unknownOutput: '0',
      },
      { purpose: 'recap', attempts: '1', input: '3', output: '0', unknownOutput: '1' },
    ],
  };
}
