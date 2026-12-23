import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import { historySourcesVisible } from './history-retention-store';
import { lifecycleBackend } from './lifecycle-store';
import type { Storage } from './types';
import { visibleWebIds } from './web-answer-sources';

const dayMs = 86_400_000;
interface ResearchQuota {
  readonly bot: number;
  readonly chat: number;
  readonly max: number;
}
type Reservation = 'reserved' | 'duplicate' | 'quota' | 'denied';

export function recordResearchPending(
  db: Database,
  scope: ConnectionScope,
  answer: string,
  question: number,
) {
  const id = db
    .prepare(
      `SELECT id FROM messages WHERE chat_id=? AND platform_message_id=?
    AND role='assistant' AND purpose='conversation' AND id>?`,
    )
    .pluck()
    .get(scope.chatId, answer, question) as number | undefined;
  if (!id || !visibleWebIds(db, scope, [id], question)) return;
  db.prepare(
    `UPDATE search_research_requests SET answer_id=? WHERE question_id=? AND chat_id=?
   AND generation=? AND provider_id IS NOT NULL AND answer_id IS NULL`,
  ).run(id, question, scope.chatId, scope.generation);
}

/** Единственный владелец создания — вызов, который сам создал резерв. */
export function researchUsage(db: Database, generation: number, now: number) {
  const start = now - (now % dayMs);
  // Незакрытый счёт остаётся в расходе и после смены суток.
  return db
    .prepare(
      `SELECT coalesce(sum(coalesce(spent,reserved)),0) AS bot,
          coalesce(sum(coalesce(spent,reserved)) FILTER(WHERE generation=?),0) AS chat
          FROM search_research_charges WHERE settled_at IS NULL OR settled_at>=?`,
    )
    .get(generation, start) as { bot: number; chat: number };
}

export function searchResearchStore(
  storage: Storage,
  scope: ConnectionScope,
  current: number,
  author: UserId,
  isCurrent: () => boolean = () => true,
) {
  const lifecycle = lifecycleBackend(storage);
  const transact = <T>(fn: (db: Database) => T) => lifecycle.transaction(scope, fn);
  const { chatId, generation } = scope;
  const allowed = (db: Database) =>
    isCurrent() &&
    !db.prepare('SELECT 1 FROM search_research_unverified LIMIT 1').get() &&
    historySourcesVisible(db, chatId, [current]) &&
    !!db
      .prepare(
        `SELECT 1 FROM messages WHERE id=? AND chat_id=? AND user_id=?
        AND role='user' AND purpose='conversation'`,
      )
      .get(current, chatId, author);
  let owned: number | undefined;
  let confirmed = false;

  function settle(id: number, credits: number) {
    if (!Number.isSafeInteger(credits) || credits < 0) return false;
    return transact((db) => {
      // Повтор с тем же счётом безопасен. Противоречивый счёт не снижает расход.
      const saved = db
        .prepare('SELECT spent FROM search_research_charges WHERE id=? AND generation=?')
        .get(id, generation) as { spent: number | null } | undefined;
      if (!saved) return false;
      if (saved.spent !== null) return saved.spent === credits;
      return (
        db
          .prepare(
            'UPDATE search_research_charges SET spent=?,settled_at=? WHERE id=? AND spent IS NULL',
          )
          .run(credits, Date.now(), id).changes === 1
      );
    });
  }

  return {
    reserve({ bot, chat, max }: ResearchQuota): Reservation {
      if (![bot, chat, max].every((n) => Number.isSafeInteger(n) && n > 0)) return 'denied';
      const result = transact((db) => {
        if (!allowed(db)) return 'denied';
        if (db.prepare('SELECT 1 FROM search_research_requests WHERE question_id=?').get(current))
          return 'duplicate';
        const now = Date.now();
        const used = researchUsage(db, generation, now);
        if (max > bot - used.bot || max > chat - used.chat) return 'quota';
        const id = Number(
          db
            .prepare(
              'INSERT INTO search_research_charges(generation,attempted_at,reserved) VALUES(?,?,?)',
            )
            .run(generation, now, max).lastInsertRowid,
        );
        db.prepare(
          `INSERT INTO search_research_requests(question_id,chat_id,generation,charge_id)
          VALUES(?,?,?,?)`,
        ).run(current, chatId, generation, id);
        return id;
      });
      if (typeof result !== 'number') return result;
      owned = result;
      return 'reserved';
    },
    confirm(providerId: string) {
      if (
        owned === undefined ||
        confirmed ||
        typeof providerId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,192}$/u.test(providerId)
      )
        return false;
      confirmed = transact(
        (db) =>
          allowed(db) &&
          db
            .prepare(
              `UPDATE OR IGNORE search_research_requests SET provider_id=?
        WHERE question_id=? AND charge_id=? AND generation=? AND provider_id IS NULL`,
            )
            .run(providerId, current, owned, generation).changes === 1,
      );
      return confirmed;
    },
    settle(credits: number) {
      // Учитываем уже подтверждённый расход и при поздней отмене. Это не даёт права выдачи.
      return owned !== undefined && confirmed && settle(owned, credits);
    },
    followup(reply?: string) {
      if (!reply) return;
      return transact((db) => {
        if (!allowed(db)) return;
        const row = db
          .prepare(
            `SELECT r.question_id,r.answer_id,r.provider_id,r.charge_id
          FROM search_research_requests r
          JOIN messages q ON q.id=r.question_id AND q.user_id=@author
          JOIN messages a ON a.id=r.answer_id AND a.platform_message_id=@reply AND a.chat_id=r.chat_id
          JOIN messages m ON m.id=@current AND m.reply_to_message_id=a.platform_message_id
          WHERE r.chat_id=@chatId AND r.generation=@generation AND a.id<@current AND r.provider_id IS NOT NULL`,
          )
          .get({ author, reply, current, chatId, generation }) as
          | { question_id: number; answer_id: number; provider_id: string; charge_id: number }
          | undefined;
        if (!row) return;
        const ids = visibleWebIds(db, scope, [row.answer_id], row.question_id);
        if (!ids) return;
        return {
          providerId: row.provider_id,
          ids,
          settle: (credits: number) => settle(row.charge_id, credits),
        };
      });
    },
  };
}
