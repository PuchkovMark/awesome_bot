import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import type { Coverage, MemberMovement } from '../contracts/cabinet-participants';
import { metricsRetention } from './metrics-retention';

interface Gap {
  kind: string;
  start: number;
  end: number;
}

function observedPeriods(start: number, from: number, through: number, gaps: Gap[]) {
  const periods: { from: number; through: number }[] = [];
  let cursor = Math.max(start, from);
  for (const gap of gaps) {
    if (gap.end <= cursor || gap.start > through || gap.end <= gap.start) continue;
    if (gap.start > cursor) periods.push({ from: cursor, through: gap.start - 1 });
    cursor = Math.max(cursor, gap.end);
  }
  if (cursor <= through) periods.push({ from: cursor, through });
  return periods;
}
export function coverage(start: number, from: number, through: number, gaps: Gap[]): Coverage {
  const ranges = observedPeriods(start, from, through, gaps);
  if (!ranges.length) return 'none';
  return ranges.length === 1 && ranges[0]!.from === from && ranges[0]!.through === through
    ? 'complete'
    : 'partial';
}
const movementFields = `count(*) FILTER(WHERE change='joined') AS joined,count(*) FILTER(WHERE change<>'joined') AS departed,
 count(*) FILTER(WHERE change='left') AS voluntary,count(*) FILTER(WHERE change='removed') AS removed,
 count(DISTINCT user_id) FILTER(WHERE change='joined') AS joinedPeople,count(DISTINCT user_id) FILTER(WHERE change<>'joined') AS departedPeople`;

const inside = `latest BETWEEN @from AND @to AND (exact=1 OR (@intervals=1 AND earliest>=@from))`;
type Window = { from: number; through: number };
/** Вызывается в транзакции отчёта или реестра. */
export function movementWindow(
  db: Database,
  target: Pick<ConnectionScope, 'chatId' | 'generation'>,
  { from, through }: Window,
  at: number,
) {
  const { chatId, generation } = target;
  const meta = db
    .prepare(
      `SELECT a.started_at AS start,a.journal_cleared_at AS clearedAt,s.last_complete_at AS snapshotAt,b.people,
   coalesce(s.last_attempt_complete=1 AND s.needs_sync=0,0) AS complete FROM participant_activity_collection a
   LEFT JOIN participant_sync s USING(chat_id,generation) LEFT JOIN chat_token_budgets b USING(chat_id,generation)
   WHERE a.chat_id=? AND a.generation=?`,
    )
    .get(chatId, generation) as
    | {
        start: number;
        clearedAt: number | null;
        snapshotAt: number | null;
        people: number | null;
        complete: number;
      }
    | undefined;
  const gaps = db
    .prepare(
      `SELECT kind,started_at AS start,coalesce(ended_at,?) AS end FROM participant_activity_gaps WHERE chat_id=? AND generation=?
   AND started_at<=? AND (ended_at IS NULL OR ended_at>?) ORDER BY started_at`,
    )
    .all(through + 1, chatId, generation, through, from) as Gap[];
  const counts =
    db.prepare(`SELECT ${movementFields} FROM participant_movements WHERE chat_id=@chatId AND generation=@generation
    AND ${inside}`);
  function movements(from: number, to: number, intervals: boolean) {
    const n = counts.get({ ...target, from, to, intervals: Number(intervals) }) as Omit<
      MemberMovement,
      'net'
    >;
    return { ...n, net: n.joined - n.departed };
  }

  const retention = metricsRetention(at).day;
  const started = Math.max(meta?.start ?? Infinity, retention);
  function totals(enabled = true) {
    const total = enabled ? movements(Math.max(from, retention), through, true) : null;
    const state = coverage(started, from, through, gaps);
    const observed: Coverage =
      state === 'none' && total && total.joined + total.departed > 0 ? 'partial' : state;
    return { total, coverage: observed };
  }
  return { meta, gaps, started, retention, movements, totals };
}
export interface MovementQuery extends Window {
  at: number;
  names?: 'joined' | 'departed' | 'left' | 'removed';
}
type Person = { user: UserId; joined: number; voluntary: number; removed: number; unknown: number };
export function participantMovements(db: Database, scope: ConnectionScope, query: MovementQuery) {
  const { chatId, generation } = scope;
  const { at, from, through, names } = query;
  if (
    ![at, from, through].every(Number.isSafeInteger) ||
    from < 0 ||
    from > through ||
    through > at
  )
    throw new TypeError();
  const window = movementWindow(db, { chatId, generation }, query, at);
  const { meta, gaps, started, retention } = window;
  const { total, coverage: state } = window.totals();
  const observed = observedPeriods(started, from, through, gaps);
  const snapshot =
    meta?.snapshotAt != null && meta.snapshotAt <= at && meta.people !== null
      ? { people: meta.people, at: meta.snapshotAt, current: !!meta.complete }
      : null;
  const params = {
    chatId,
    generation,
    from: Math.max(from, retention),
    to: through,
    at,
    intervals: 1,
  };
  // Пересекающие границу сверки показываются отдельно, без приписывания их периоду.
  const uncertain = db
    .prepare(
      `SELECT count(*) FILTER(WHERE change='joined') joined,
 count(*) FILTER(WHERE change='absent') departed FROM participant_movements
 WHERE chat_id=@chatId AND generation=@generation AND exact=0 AND latest BETWEEN @from AND @at
 AND earliest<=@to AND (earliest<@from OR latest>@to)`,
    )
    .get(params) as { joined: number; departed: number };
  const people = names
    ? (db
        .prepare(
          `SELECT user_id AS user, count(*) FILTER(WHERE change='joined') joined,
 count(*) FILTER(WHERE change='left') voluntary,count(*) FILTER(WHERE change='removed') removed,
 count(*) FILTER(WHERE change='absent') AS unknown FROM participant_movements m
 WHERE chat_id=@chatId AND generation=@generation AND ${inside}
 AND (change=@names OR (@names='departed' AND change<>'joined'))
 AND instr(user_id,':')>1 AND NOT EXISTS (SELECT 1 FROM personal_deletions d
 WHERE d.chat_id=m.chat_id AND d.generation=m.generation AND d.user_id=m.user_id AND d.confirmed_at IS NOT NULL)
 GROUP BY user_id ORDER BY max(latest) DESC,user_id LIMIT 8`,
        )
        .all({ ...params, names }) as Person[])
    : [];
  const namedCount =
    names === 'left' || names === 'removed'
      ? (db
          .prepare(
            `SELECT count(DISTINCT user_id) FROM participant_movements WHERE chat_id=@chatId AND generation=@generation AND ${inside} AND change=@names`,
          )
          .pluck()
          .get({ ...params, names }) as number)
      : names === 'joined'
        ? total?.joinedPeople
        : names === 'departed'
          ? total?.departedPeople
          : 0;
  return {
    snapshot,
    coverage: state,
    observed: observed.slice(-4),
    moreIntervals: observed.length > 4,
    total: state === 'none' ? null : total,
    uncertain,
    people,
    namedCount: namedCount ?? 0,
  };
}
