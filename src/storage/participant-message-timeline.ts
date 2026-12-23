import type { Database } from 'better-sqlite3';
import type { CabinetTarget } from '../contracts/cabinet-bot';
import type {
  Coverage,
  MessageChecks,
  MessageCount,
  MessageTimeline,
} from '../contracts/cabinet-participants';
import type { metricsWindow } from '../core/chat-request-metrics';
import { activityMessages, pendingHistory } from './participant-history';

function sum(parts: MessageCount[]): MessageCount {
  if (!parts.some((part) => part.count !== null)) return { count: null, coverage: 'none' };
  return {
    count: parts.reduce((n, part) => n + (part.count ?? 0), 0),
    coverage: parts.every((part) => part.coverage === 'complete') ? 'complete' : 'partial',
  };
}

type Source = CabinetTarget & { cleared: number; expired: number };
type Window = ReturnType<typeof metricsWindow>;

/** Считаем только известные исходники. В ответ не выходят номера и тексты. */
export function messageChecks(db: Database, source: Source, window: Window) {
  const { from, through, granularity } = window;
  const step = granularity === 'hour' ? 3_600_000 : 86_400_000;
  const revision =
    db
      .prepare('SELECT revision FROM connection_source_boundaries WHERE chat_id=? AND generation=?')
      .pluck()
      .get(source.chatId, source.generation) ?? 0;
  const gaps = db
    .prepare(
      `SELECT timestamp-timestamp%@step AS at,reason,count(*) AS n FROM (${pendingHistory})
    WHERE timestamp BETWEEN @from AND @through GROUP BY 1,2`,
    )
    .all({ ...source, revision, from, through, step }) as {
    at: number;
    reason: 'excluded' | 'unavailable' | null;
    n: number;
  }[];
  const checks: MessageChecks = {
    confirmed: null,
    expired: from <= source.expired,
    pending: 0,
    excluded: 0,
    unavailable: 0,
  };
  const incomplete = new Set<number>();
  for (const { at, reason, n } of gaps) {
    checks[reason ?? 'pending'] += n;
    incomplete.add(at);
  }
  return { checks, incomplete };
}

export function messageTimeline(
  db: Database,
  source: Source,
  window: Window,
  incomplete: ReadonlySet<number>,
  observed: (from: number, to: number) => Coverage,
  user?: string,
): MessageTimeline {
  const { from, through, granularity } = window;
  const step = granularity === 'hour' ? 3_600_000 : 86_400_000;
  const rows = db
    .prepare(
      `WITH ${activityMessages} SELECT timestamp-timestamp%@step AS at,count(*) AS count
    FROM activity_messages WHERE timestamp BETWEEN @from AND @through AND (@user IS NULL OR user_id=@user) GROUP BY at`,
    )
    .all({
      ...source,
      expired: Math.max(source.expired, from - 1),
      from,
      through,
      step,
      user: user ?? null,
    }) as {
    at: number;
    count: number;
  }[];
  const counts = new Map(rows.map((entry) => [entry.at, entry.count]));
  const weekdayParts = Array.from({ length: 7 }, () => [] as MessageCount[]);
  const points = window.points.map((start, i) => {
    const end = (window.points[i + 1] ?? through + 1) - 1,
      parts: MessageCount[] = [];
    for (let at = start; at <= end; at += step) {
      const count = counts.get(at) ?? 0,
        coverage = observed(at, Math.min(at + step - 1, end));
      const part: MessageCount = {
        count: !count && (coverage === 'none' || incomplete.has(at)) ? null : count,
        coverage: incomplete.has(at) || (coverage === 'none' && count) ? 'partial' : coverage,
      };
      parts.push(part);
      weekdayParts[(new Date(at).getUTCDay() + 6) % 7]!.push(part);
    }
    return { at: start, ...sum(parts) };
  });
  const total = sum(points);
  if (!total.count && incomplete.size) total.count = null;
  return { total, points, weekdays: weekdayParts.map(sum) };
}
