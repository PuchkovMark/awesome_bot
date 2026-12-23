import { validBreakdown } from './token-breakdown-validation';
import type { CabinetQuery } from './cabinet-bot';

type Fields = Record<string, unknown>;
function object(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
const decimal = (value: unknown) => typeof value === 'string' && /^\d+$/u.test(value);
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value <= 8_640_000_000_000_000;
const start = (value: unknown) => value === null || timestamp(value);
const duration = (value: unknown) =>
  value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0);
function counters(value: unknown, keys: readonly string[]): value is Fields {
  return object(value) && keys.every((k) => decimal(value[k]));
}
function amounts(value: unknown) {
  return counters(value, ['input', 'output', 'unknownInput', 'unknownOutput']);
}
function tokens(report: Fields, points: Fields[]) {
  const { split, total } = report;
  if (!validBreakdown(report.purposes, total)) return false;
  if (
    !object(split) ||
    !start(split.startedAt) ||
    !['image', 'web', 'both', 'generator'].every((k) => {
      const t = split[k];
      return object(t) && amounts(t) && decimal(t.attempts);
    })
  )
    return false;
  if (
    !points.every(
      (p) => (p.tokens === null || decimal(p.tokens)) && typeof p.incomplete === 'boolean',
    )
  )
    return false;
  return (
    total === null ||
    (object(total) &&
      amounts(total.tokens) &&
      object(total.main) &&
      amounts(total.main.tokens) &&
      object(total.subagents) &&
      amounts(total.subagents.tokens) &&
      amounts(total.background) &&
      amounts(total.initiative) &&
      decimal(total.initiativeDelivered))
  );
}
const metrics = [
  'requests',
  'images',
  'web',
  'waiting',
  'processing',
  'errors',
  'quota',
  'partial',
  'unknown',
];
const model = ['steps', 'attempts', 'errors', 'tools'];
function samples(total: Fields) {
  if (!('waitingCount' in total) && !('processingCount' in total)) return true;
  return ['waiting', 'processing'].every((field) => {
    const count = total[field + 'Count'];
    return (
      typeof count === 'string' &&
      decimal(count) &&
      /^0+$/u.test(count) === (total[field + 'Ms'] === null)
    );
  });
}
function activity(report: Fields, points: Fields[]) {
  const { total, operations } = report;
  if (
    !start(report.requestsStartedAt) ||
    !start(report.operationsStartedAt) ||
    !Array.isArray(operations) ||
    !operations.every(
      (op) =>
        object(op) &&
        typeof op.operation === 'string' &&
        typeof op.outcome === 'string' &&
        (op.source === undefined || typeof op.source === 'string') &&
        Number.isSafeInteger(op.count) &&
        Number(op.count) >= 0 &&
        duration(op.meanMs),
    )
  )
    return false;
  if (!points.every((p) => metrics.every((k) => p[k] === null || decimal(p[k])))) return false;
  return (
    total === null ||
    (counters(total, [
      'requests',
      'images',
      'web',
      'quota',
      'queueFull',
      'flood',
      'expired',
      'interrupted',
      'delivered',
      'partial',
      'unknown',
      'failed',
      'started',
      'finished',
    ]) &&
      samples(total) &&
      duration(total.waitingMs) &&
      duration(total.processingMs) &&
      counters(total.main, model) &&
      counters(total.subagents, model))
  );
}

export function validReportReply(
  query: Extract<CabinetQuery, { operation: 'report' | 'local_report' }>,
  value: unknown,
) {
  if (!object(value)) return false;
  const local = query.operation === 'local_report';
  if (local && value.section !== query.section) return false;
  const report = local ? value.report : value;
  if (!object(report) || report.period !== query.period || !start(report.startedAt)) return false;
  const { from, through, granularity, points } = report;
  const grain = { today: 'hour', week: 'day', month: 'day', year: 'month' } as const;
  if (
    !timestamp(from) ||
    !timestamp(through) ||
    from > through ||
    granularity !== grain[query.period] ||
    !Array.isArray(points) ||
    !points.every((p) => object(p) && timestamp(p.at) && p.at >= from && p.at <= through)
  )
    return false;
  if (local) return query.section === 'tokens' ? tokens(report, points) : activity(report, points);
  return activity(report, points) && tokens(report, points);
}
