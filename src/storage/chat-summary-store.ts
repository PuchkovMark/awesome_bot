import { rememberFacts, type MemoryChange } from './memory-evidence';
import { createHash, randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import { historyBounds, historySourcesVisible } from './history-retention-store';
import { readRecapInput } from './recap-clarifications';
import { lifecycleBackend } from './lifecycle-store';

export interface SummaryPeriod {
  readonly from: number;
  readonly to: number;
  readonly timezone: string;
}
export type SummaryLevel = 'fragment' | 'day' | 'rolling';
export interface SummaryEntry {
  readonly id: number;
  readonly level: SummaryLevel;
  readonly text: string;
  readonly from: number;
  readonly to: number;
  readonly lastId: number;
  readonly count: number;
}
export interface RecapRevision {
  readonly format: number;
  readonly model: string;
}
export type SummaryFact = readonly [string, ...number[]];
export interface RecapContinuation {
  consumed: number;
  draft: { text: string; facts: readonly SummaryFact[] };
}
export interface SummaryMessage {
  readonly id: number;
  readonly timestamp: number;
  readonly author: string;
  readonly authorNumber?: number | null;
  readonly text: string;
  readonly reply?: number | null;
}
const fields =
  's.id,s.level,s.text,s.starts_at AS "from",s.ends_at AS "to",s.last_id AS lastId,s.source_count AS count';
const visible = "m.chat_id=? AND m.purpose='conversation' AND m.id>? AND m.timestamp>?";

// В формате 1 модель могла стереть прежние факты. Пересчитываем только
// запрошенные части, включая старые дневные и недельные обёртки таких фрагментов.
const compatibleRecap = `s.recap_format<>1 AND (s.recap_format<>0 OR NOT EXISTS (
  WITH RECURSIVE tree(id) AS (
    SELECT child FROM chat_summary_parts WHERE parent=s.id
    UNION SELECT p.child FROM tree JOIN chat_summary_parts p ON p.parent=tree.id
  )
  SELECT 1 FROM tree JOIN chat_summaries old ON old.id=tree.id WHERE old.recap_format=1
))`;

function parameters(db: Database, scope: ConnectionScope) {
  const bounds = historyBounds(db, scope.chatId);
  return [scope.chatId, bounds.clearedThrough, bounds.expiredThrough];
}
function sourceIds(db: Database, id: number): number[] {
  return db
    .prepare('SELECT message_id FROM chat_summary_sources WHERE summary_id=? ORDER BY message_id')
    .pluck()
    .all(id) as number[];
}
export function chatSummaryStore(storage: object, access: 'ordinary' | 'recap' = 'ordinary') {
  const life = lifecycleBackend(storage);
  const compatibleAccess =
    access === 'recap'
      ? "s.workflow_access IN ('legacy','recap')"
      : "s.workflow_access IN ('legacy','ordinary')";
  const sourceView = access === 'recap' ? 'context_recap_messages' : 'context_visible_messages';
  // Чужая сводка не должна оказаться в выдаче даже как признак наличия памяти.
  const selected = `(NOT EXISTS(SELECT 1 FROM private_context_heads h WHERE h.chat_id=s.chat_id)
    OR (s.source_count>0 AND s.source_count=(SELECT count(*) FROM chat_summary_sources x JOIN ${sourceView} v ON v.id=x.message_id AND v.chat_id=s.chat_id WHERE x.summary_id=s.id)))`;
  function sourcesCurrent(db: Database, scope: ConnectionScope, ids: readonly number[]) {
    if (access === 'ordinary') return historySourcesVisible(db, scope.chatId, ids);
    return (
      db
        .prepare(
          `SELECT count(*) FROM context_recap_messages m WHERE ${visible} AND m.id IN (SELECT value FROM json_each(?))`,
        )
        .pluck()
        .get(...parameters(db, scope), JSON.stringify(ids)) === ids.length
    );
  }
  function valid(db: Database, scope: ConnectionScope, id: number) {
    const stored = db
      .prepare(
        `SELECT source_count FROM chat_summaries s WHERE chat_id=? AND generation=? AND id=? AND ${compatibleAccess}`,
      )
      .pluck()
      .get(scope.chatId, scope.generation, id);
    if (typeof stored !== 'number' || stored === 0) return false;
    const ids = sourceIds(db, id);
    return ids.length === stored && sourcesCurrent(db, scope, ids);
  }
  return {
    recapInput(scope: ConnectionScope, input: number) {
      return life.transaction(scope, (db) => readRecapInput(db, scope, input));
    },
    hasComposites(scope: ConnectionScope) {
      return life.transaction(
        scope,
        (db) =>
          !!db
            .prepare(
              `SELECT 1 FROM chat_summaries s WHERE chat_id=? AND generation=? AND level IN ('day','rolling') AND text IS NOT NULL AND ${selected} LIMIT 1`,
            )
            .get(scope.chatId, scope.generation),
      );
    },
    inputsCurrent(scope: ConnectionScope, ids: readonly number[]) {
      return life.transaction(scope, (db) => sourcesCurrent(db, scope, ids));
    },
    recoveryCoverage(scope: ConnectionScope, period: SummaryPeriod, cutoff: number) {
      return life.transaction(scope, (db) => {
        const params = {
          chatId: scope.chatId,
          generation: scope.generation,
          ...period,
          cutoff,
          ...historyBounds(db, scope.chatId),
        };
        const pass = db
          .prepare(
            `SELECT min(done) FROM recap_recovery_days
          WHERE chat_id=@chatId AND generation=@generation AND starts_at<@to AND ends_at>@from`,
          )
          .pluck()
          .get(params);
        if (pass === 0) return { pending: true, partial: true };
        const excluded = db
          .prepare(
            `SELECT 1 FROM recap_source_exclusions x JOIN messages m ON m.id=x.message_id
            WHERE x.chat_id=@chatId AND x.generation=@generation AND m.timestamp>=@from AND m.timestamp<@to
            AND m.id<=@cutoff AND m.id>@clearedThrough AND m.timestamp>@expiredThrough
            AND (EXISTS(SELECT 1 FROM personal_visible_messages v WHERE v.id=m.id)
              OR EXISTS(SELECT 1 FROM recap_recovery_candidates c WHERE c.id=m.id)) LIMIT 1`,
          )
          .get(params);
        const clipped =
          period.from <= params.expiredThrough ||
          (params.clearedThrough > 0 &&
            period.from <
              ((db
                .prepare(
                  `SELECT min(m.timestamp) FROM ${sourceView} m WHERE ${visible} AND m.id<=?`,
                )
                .pluck()
                .get(...parameters(db, scope), cutoff) as number | null) ?? period.from));
        const joinedDuringPeriod =
          db
            .prepare('SELECT 1 FROM chats WHERE chat_id=? AND created_at>? AND created_at<?')
            .get(scope.chatId, period.from, period.to) &&
          db
            .prepare(
              `SELECT 1 FROM ${sourceView} m JOIN chats c ON c.chat_id=m.chat_id WHERE m.chat_id=? AND m.timestamp<c.created_at AND m.id<=? LIMIT 1`,
            )
            .get(scope.chatId, cutoff) === undefined;
        if (excluded || clipped || joinedDuringPeriod) return { pending: false, partial: true };
        const missing = db
          .prepare(
            `SELECT 1 FROM recap_recovery_candidates m LEFT JOIN recap_recovery_sources r ON r.message_id=m.id
          WHERE m.chat_id=@chatId AND m.generation=@generation AND m.timestamp>=@from AND m.timestamp<@to
          AND m.id<=@cutoff AND m.id>@clearedThrough AND m.timestamp>@expiredThrough AND (r.outcome IS NULL OR r.outcome IN ('missing','mismatch')) LIMIT 1`,
          )
          .get(params);
        return { pending: false, partial: !!missing };
      });
    },
    bounds(scope: ConnectionScope, cutoff = Number.MAX_SAFE_INTEGER) {
      return life.transaction(
        scope,
        (db) =>
          db
            .prepare(
              `SELECT min(m.timestamp) AS first, max(m.timestamp) AS last, max(m.id) AS cutoff FROM ${sourceView} m WHERE ${visible} AND m.id<=?`,
            )
            .get(...parameters(db, scope), cutoff) as {
            first: number | null;
            last: number | null;
            cutoff: number | null;
          },
      );
    },
    chronologicalIds(scope: ConnectionScope, period: SummaryPeriod, cutoff: number) {
      return life.transaction(
        scope,
        (db) =>
          db
            .prepare(
              `SELECT m.id FROM ${sourceView} m WHERE ${visible} AND m.timestamp>=? AND m.timestamp<? AND m.id<=? ORDER BY m.timestamp,m.id`,
            )
            .pluck()
            .all(...parameters(db, scope), period.from, period.to, cutoff) as number[],
      );
    },
    ids(scope: ConnectionScope, period: SummaryPeriod, cutoff: number) {
      return life.transaction(scope, (db) => {
        const query = db
          .prepare(
            `SELECT m.id FROM ${sourceView} m WHERE ${visible} AND m.timestamp>=? AND m.timestamp<? AND m.id<=? AND m.id>? ORDER BY m.id LIMIT 512`,
          )
          .pluck();
        const args = [...parameters(db, scope), period.from, period.to, cutoff];
        const ids: number[] = [];
        for (;;) {
          const page = query.all(...args, ids.at(-1) ?? 0) as number[];
          ids.push(...page);
          if (page.length < 512) return ids;
        }
      });
    },
    /** Только связи внутри проверенной выборки. Тексты для пересказа читаются
     * отдельно, после отбора пар из разных частей. */
    replyLinks(scope: ConnectionScope, ids: readonly number[]) {
      return life.transaction(scope, (db) => {
        if (!sourcesCurrent(db, scope, ids)) return null;
        return db
          .prepare(
            `WITH selected(id) AS MATERIALIZED (SELECT value FROM json_each(?))
            SELECT m.id, p.id AS reply FROM selected s
            JOIN messages m ON m.id=s.id
            JOIN messages p ON p.chat_id=m.chat_id AND p.platform_message_id=m.reply_to_message_id
            WHERE m.chat_id=? AND p.id IN (SELECT id FROM selected)`,
          )
          .all(JSON.stringify(ids), scope.chatId) as { id: number; reply: number }[];
      });
    },
    messages(
      scope: ConnectionScope,
      ids: readonly number[],
      permittedReplies: readonly number[] = ids,
    ) {
      return life.transaction(
        scope,
        (db) =>
          db
            .prepare(
              `SELECT m.id,m.timestamp,m.author_name AS author,m.text,
                  (SELECT a.author_number FROM personal_visible_messages v JOIN chat_author_labels a
                    ON a.chat_id=v.chat_id AND a.generation=? AND a.user_id=v.user_id
                    WHERE v.id=m.id AND v.chat_id=m.chat_id AND v.role='user') AS authorNumber,
                  (SELECT p.id FROM messages original JOIN messages p ON p.chat_id=original.chat_id
                    AND p.platform_message_id=original.reply_to_message_id
                    WHERE original.id=m.id AND p.id IN (SELECT value FROM json_each(?))) AS reply
                  FROM ${sourceView} m WHERE ${visible} AND m.id IN (SELECT value FROM json_each(?)) ORDER BY m.timestamp,m.id`,
            )
            .all(
              scope.generation,
              JSON.stringify(permittedReplies),
              ...parameters(db, scope),
              JSON.stringify(ids),
            ) as SummaryMessage[],
      );
    },
    /** Поиск по редакциям ограничен точным списком доступных источников.
     * Сохранённый диапазон может быть шире лишь у старых фрагментов дневной разбивки. */
    coverage(
      scope: ConnectionScope,
      period: SummaryPeriod,
      cutoff: number,
      ids: readonly number[],
      format: number,
    ) {
      return life.transaction(scope, (db) => {
        const order = new Map(ids.map((id, i) => [id, i]));
        const used = new Set<number>();
        const result: { entry: SummaryEntry; ids: number[]; facts: SummaryFact[] }[] = [];
        const candidates = db
          .prepare(
            `SELECT ${fields},s.recap_facts AS facts,s.recap_format AS format
          FROM chat_summaries s WHERE s.chat_id=? AND s.generation=? AND s.timezone=? AND s.last_id<=?
            AND s.ends_at>? AND s.starts_at<? AND s.text IS NOT NULL AND s.text<>''
            AND (s.recap_format=? OR s.recap_format=0) AND ${compatibleRecap} AND ${compatibleAccess}
            ORDER BY s.recap_format DESC,s.source_count DESC,s.id DESC`,
          )
          .all(
            scope.chatId,
            scope.generation,
            period.timezone,
            cutoff,
            period.from,
            period.to,
            format,
          ) as (SummaryEntry & { facts: string | null; format: number })[];
        for (const row of candidates) {
          if (used.size === ids.length) break;
          if (row.count > ids.length - used.size || used.has(row.lastId) || !order.has(row.lastId))
            continue;
          const covered = sourceIds(db, row.id);
          if (covered.length !== row.count || covered.some((id) => used.has(id) || !order.has(id)))
            continue;
          covered.sort((a, b) => order.get(a)! - order.get(b)!);
          if (
            order.get(covered.at(-1)!)! - order.get(covered[0]!)! + 1 !== covered.length ||
            !sourcesCurrent(db, scope, covered)
          )
            continue;
          if (!row.format && !this.chronologicalCoverage(scope, row.id, covered)) continue;
          const { facts, ...entry } = row;
          result.push({
            entry,
            ids: covered,
            facts: facts ? (JSON.parse(facts) as SummaryFact[]) : [],
          });
          for (const id of covered) used.add(id);
        }
        return result.sort((a, b) => order.get(a.ids[0]!)! - order.get(b.ids[0]!)!);
      });
    },
    interval(scope: ConnectionScope, ids: readonly number[]) {
      return life.transaction(
        scope,
        (db) =>
          db
            .prepare(
              `SELECT min(m.timestamp) AS first,max(m.timestamp) AS last,count(*) AS n FROM ${sourceView} m
          WHERE ${visible} AND m.id IN (SELECT value FROM json_each(?))`,
            )
            .get(...parameters(db, scope), JSON.stringify(ids)) as {
            first: number | null;
            last: number | null;
            n: number;
          },
      );
    },
    entries(scope: ConnectionScope, period: SummaryPeriod, level: SummaryLevel, cutoff: number) {
      return life.transaction(scope, (db) => {
        const rows = db
          .prepare(
            `SELECT ${fields} FROM chat_summaries s WHERE chat_id=? AND generation=? AND level=? AND timezone=? AND
            ((starts_at=? AND ends_at=?) OR (level='fragment' AND recap_format>0 AND starts_at>=? AND ends_at<=?))
            AND ${compatibleRecap}
            AND last_id<=? AND text IS NOT NULL AND ${selected} ORDER BY id DESC`,
          )
          .all(
            scope.chatId,
            scope.generation,
            level,
            period.timezone,
            period.from,
            period.to,
            period.from,
            period.to,
            cutoff,
          ) as SummaryEntry[];
        return rows.filter((row) => valid(db, scope, row.id));
      });
    },
    chronologicalCoverage(scope: ConnectionScope, entry: number, ids: readonly number[]) {
      return life.transaction(scope, (db) => {
        // Порядок вставки child совпадает с порядком заметок в запросе сжатия.
        const ordered = db
          .prepare(
            `WITH RECURSIVE tree(id,path) AS (
          SELECT id,'' FROM chat_summaries WHERE id=? AND chat_id=? AND generation=?
          UNION ALL SELECT p.child, t.path || '/' || printf('%020d',p.rowid) FROM tree t JOIN chat_summary_parts p ON p.parent=t.id
        )
        SELECT m.id FROM tree t JOIN chat_summary_sources x ON x.summary_id=t.id JOIN messages m ON m.id=x.message_id
        WHERE NOT EXISTS (SELECT 1 FROM chat_summary_parts p WHERE p.parent=t.id)
        ORDER BY t.path,m.timestamp,m.id`,
          )
          .pluck()
          .all(entry, scope.chatId, scope.generation);
        return ordered.length === ids.length && ordered.every((id, i) => id === ids[i]);
      });
    },
    sources(scope: ConnectionScope, entry: number) {
      return life.transaction(scope, (db) => (valid(db, scope, entry) ? sourceIds(db, entry) : []));
    },
    current(scope: ConnectionScope, entries: readonly number[]) {
      return life.transaction(scope, (db) => entries.every((id) => valid(db, scope, id)));
    },
    claim(
      scope: ConnectionScope,
      period: SummaryPeriod,
      level: SummaryLevel,
      ids: readonly number[],
      parts: readonly number[],
      now: number,
      background = false,
      jobId?: number,
      revision?: RecapRevision,
    ) {
      return life.transaction(scope, (db) => {
        if (
          !ids.length ||
          !sourcesCurrent(db, scope, ids) ||
          !parts.every((id) => valid(db, scope, id))
        )
          return null;
        const fingerprint = createHash('sha256')
          .update(JSON.stringify([access, ids, parts, revision?.format ?? 0]))
          .digest('hex');
        const key = [
          scope.chatId,
          scope.generation,
          level,
          period.timezone,
          period.from,
          period.to,
          fingerprint,
        ];
        if (revision) {
          const conflict = db
            .prepare(
              `SELECT s.recap_pending AS pending,s.claimed_until AS until
            FROM chat_summaries s JOIN chat_summary_sources x ON x.summary_id=s.id
            WHERE s.chat_id=? AND s.generation=? AND s.text IS NULL
              AND ${compatibleAccess} AND (s.claimed_until>? OR s.recap_pending>0)
              AND x.message_id IN (SELECT value FROM json_each(?)) LIMIT 1`,
            )
            .get(scope.chatId, scope.generation, now, JSON.stringify(ids)) as
            { pending: number; until: number } | undefined;
          if (conflict) return conflict.until > now ? null : { kind: 'deferred' as const };
        }
        const inserted = db
          .prepare(
            'INSERT OR IGNORE INTO chat_summaries(chat_id,generation,level,timezone,starts_at,ends_at,fingerprint,last_id,source_count) VALUES(?,?,?,?,?,?,?,?,?)',
          )
          .run(
            ...key,
            ids.reduce((highest, id) => Math.max(highest, id), 0),
            ids.length,
          );
        const row = db
          .prepare(
            `SELECT ${fields},s.retry_after AS retryAfter FROM chat_summaries s WHERE chat_id=? AND generation=? AND level=? AND timezone=? AND starts_at=? AND ends_at=? AND fingerprint=?`,
          )
          .get(...key) as Omit<SummaryEntry, 'text'> & { text: string | null; retryAfter: number };
        if (row.text !== null) return { kind: 'ready' as const, entry: { ...row, text: row.text } };
        if (background && row.retryAfter > now) return { kind: 'deferred' as const };
        if (inserted.changes) {
          db.prepare('INSERT INTO chat_summary_sources SELECT ?,value FROM json_each(?)').run(
            row.id,
            JSON.stringify(ids),
          );
          db.prepare('INSERT INTO chat_summary_parts SELECT ?,value FROM json_each(?)').run(
            row.id,
            JSON.stringify(parts),
          );
        }
        const token = randomUUID();
        const changed = db
          .prepare(
            'UPDATE chat_summaries SET claim=?,claimed_until=?,recap_job_id=?,recap_format=?,recap_model=?,workflow_access=?,recap_pending=0 WHERE id=? AND (claim IS NULL OR claimed_until<=?) AND recap_pending=0',
          )
          .run(
            token,
            now + 120_000,
            jobId ?? null,
            revision?.format ?? 0,
            revision?.model ?? null,
            access,
            row.id,
            now,
          );
        return changed.changes ? { kind: 'owned' as const, id: row.id, token } : null;
      });
    },
    continuation(
      scope: ConnectionScope,
      period: SummaryPeriod,
      ids: readonly number[],
      format: number,
    ) {
      if (!ids.length) return;
      return life.transaction(scope, (db) => {
        const row = db
          .prepare(
            `SELECT s.id AS summary,x.message_id AS id,c.consumed,c.draft
          FROM recap_continuations c JOIN chat_summaries s ON s.id=c.summary_id
          JOIN chat_summary_sources x ON x.summary_id=s.id
          WHERE s.chat_id=? AND s.generation=? AND s.recap_format=? AND s.source_count=1 AND ${compatibleAccess}
            AND s.timezone=? AND s.starts_at>=? AND s.ends_at<=? AND s.text IS NULL
            AND x.message_id IN (SELECT value FROM json_each(?)) ORDER BY s.starts_at,x.message_id LIMIT 1`,
          )
          .get(
            scope.chatId,
            scope.generation,
            format,
            period.timezone,
            period.from,
            period.to,
            JSON.stringify(ids),
          ) as { id: number; summary: number; consumed: number; draft: string } | undefined;
        if (!row || !valid(db, scope, row.summary)) return;
        return {
          id: row.id,
          consumed: row.consumed,
          draft: JSON.parse(row.draft) as RecapContinuation['draft'],
        };
      });
    },
    advance(scope: ConnectionScope, id: number, token: string, part: RecapContinuation) {
      return life.transaction(scope, (db) => {
        if (
          !valid(db, scope, id) ||
          !db
            .prepare(
              'UPDATE chat_summaries SET recap_pending=0 WHERE id=? AND claim=? AND text IS NULL AND source_count=1',
            )
            .run(id, token).changes
        )
          return false;
        return (
          db
            .prepare(
              `INSERT INTO recap_continuations(summary_id,consumed,draft) VALUES(?,?,?)
          ON CONFLICT(summary_id) DO UPDATE SET consumed=excluded.consumed,draft=excluded.draft
          WHERE excluded.consumed>consumed`,
            )
            .run(id, part.consumed, JSON.stringify(part.draft)).changes === 1
        );
      });
    },
    pending(scope: ConnectionScope, id: number, token: string, at: number) {
      return life.transaction(
        scope,
        (db) =>
          db
            .prepare(
              'UPDATE chat_summaries SET recap_pending=? WHERE id=? AND claim=? AND chat_id=? AND generation=?',
            )
            .run(at, id, token, scope.chatId, scope.generation).changes === 1,
      );
    },
    partialFacts(scope: ConnectionScope, id: number, token: string) {
      return life.transaction(scope, (db) => {
        const data = db
          .prepare(
            'SELECT recap_facts FROM chat_summaries WHERE id=? AND chat_id=? AND generation=? AND claim=? AND text IS NULL',
          )
          .pluck()
          .get(id, scope.chatId, scope.generation, token);
        if (typeof data !== 'string') return undefined;
        return JSON.parse(data) as SummaryFact[];
      });
    },
    savePartial(scope: ConnectionScope, id: number, token: string, facts: readonly SummaryFact[]) {
      return life.transaction(scope, (db) => {
        if (!valid(db, scope, id) || !facts.length) return false;
        const sources = new Set(sourceIds(db, id));
        if (
          facts.some(
            ([, ...refs]) => !refs.length || refs.length > 2 || refs.some((id) => !sources.has(id)),
          )
        )
          return false;
        return (
          db
            .prepare(
              'UPDATE chat_summaries SET recap_facts=?,recap_pending=0 WHERE id=? AND claim=? AND claimed_until>? AND text IS NULL',
            )
            .run(JSON.stringify(facts), id, token, Date.now()).changes === 1
        );
      });
    },
    hold(scope: ConnectionScope, id: number, token: string) {
      return life.transaction(
        scope,
        (db) =>
          valid(db, scope, id) &&
          db
            .prepare(
              'UPDATE chat_summaries SET claimed_until=? WHERE id=? AND claim=? AND (recap_format=0 OR claimed_until>?)',
            )
            .run(Date.now() + 120000, id, token, Date.now()).changes === 1,
      );
    },
    release(scope: ConnectionScope, id: number, token: string, retryAfter?: number) {
      life.transaction(scope, (db) =>
        db
          .prepare(
            'UPDATE chat_summaries SET claimed_until=0,claim=NULL,recap_job_id=NULL,retry_after=coalesce(?,retry_after) WHERE id=? AND claim=? AND chat_id=? AND generation=?',
          )
          .run(retryAfter ?? null, id, token, scope.chatId, scope.generation),
      );
    },
    finish(
      scope: ConnectionScope,
      id: number,
      token: string,
      text: string | null,
      facts?: readonly SummaryFact[],
      memory?: readonly MemoryChange[],
    ) {
      return life.transaction(scope, (db) => {
        if (!valid(db, scope, id)) return null;
        const row = db
          .prepare(
            `UPDATE chat_summaries SET text=?,recap_facts=?,recap_pending=0,claim=NULL,claimed_until=0,recap_job_id=NULL,retry_after=0 WHERE id=? AND claim=? AND (recap_format=0 OR claimed_until>?) RETURNING id,level,text,starts_at AS "from",ends_at AS "to",last_id AS lastId,source_count AS count`,
          )
          .get(text, facts ? JSON.stringify(facts) : null, id, token, Date.now()) as
          SummaryEntry | undefined;
        if (text !== null && row && memory?.length)
          rememberFacts(db, scope, memory, new Set(sourceIds(db, id)), facts);
        return text !== null && row ? row : null;
      });
    },
    reserveNotice(scope: ConnectionScope, id: number) {
      return life.transaction(
        scope,
        (db) =>
          historySourcesVisible(db, scope.chatId, [id]) &&
          db.prepare('INSERT OR IGNORE INTO chat_summary_notices(message_id) VALUES(?)').run(id)
            .changes === 1,
      );
    },
    confirmNotice(scope: ConnectionScope, id: number) {
      life.transaction(scope, (db) =>
        db
          .prepare(
            'UPDATE chat_summary_notices SET delivered=1 WHERE message_id=? AND EXISTS(SELECT 1 FROM messages WHERE id=? AND chat_id=?)',
          )
          .run(id, id, scope.chatId),
      );
    },
  };
}
export type ChatSummaryStore = ReturnType<typeof chatSummaryStore>;
