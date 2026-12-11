import type { Database } from 'better-sqlite3';
import type { CabinetTarget } from '../contracts/cabinet-bot';
import type { Coverage, MessageCount, MessageTimeline } from '../contracts/cabinet-participants';
import type { metricsWindow } from '../core/chat-request-metrics';
import { activityMessages } from './participant-history';

function sum(parts: MessageCount[]): MessageCount {
  if (!parts.some((part) => part.count !== null)) return { count: null, coverage: 'none' };
  return {
    count: parts.reduce((n, part) => n + (part.count ?? 0), 0),
    coverage: parts.every((part) => part.coverage === 'complete') ? 'complete' : 'partial',
  };
}

export function messageTimeline(
  db: Database,
  source: CabinetTarget & { cleared: number; expired: number },
  window: ReturnType<typeof metricsWindow>,
  observed: (from: number, to: number) => Coverage,
): MessageTimeline {
  const { from, through, granularity } = window;
  const step = granularity === 'hour' ? 3_600_000 : 86_400_000;
  const rows = db
    .prepare(
      `WITH ${activityMessages} SELECT timestamp-timestamp%@step AS at,count(*) AS count
    FROM activity_messages WHERE timestamp BETWEEN @from AND @through GROUP BY at`,
    )
    .all({ ...source, expired: Math.max(source.expired, from - 1), from, through, step }) as {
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
        count: coverage === 'none' && !count ? null : count,
        coverage: coverage === 'none' && count ? 'partial' : coverage,
      };
      parts.push(part);
      weekdayParts[(new Date(at).getUTCDay() + 6) % 7]!.push(part);
    }
    return { at: start, ...sum(parts) };
  });
  return { total: sum(points), points, weekdays: weekdayParts.map(sum) };
}
