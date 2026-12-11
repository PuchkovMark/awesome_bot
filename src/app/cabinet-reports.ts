import type { readMediaTokens } from '../storage/media-token-store';
import type { CabinetReport, CabinetPeriod } from '../contracts/cabinet-reports';
import type { MediaActivity } from '../contracts/media-activity';
import type { UserId, ConnectionScope } from '../contracts/index';
import type { CabinetResult } from '../contracts/cabinet-bot';
import type { createAuthorizationService } from '../core/authorization/service';
import { calendarMetrics, type ChatMetricsReport } from '../core/chat-request-metrics';
import { chatRequestMetricsStore } from '../storage/chat-request-metrics-store';
import type { readMediaBuckets } from '../storage/media-activity-store';
import type { Storage } from '../storage/types';

type Total = NonNullable<ChatMetricsReport['total']>;
const tokens = (t: Total['tokens']) => ({
  input: String(t.input),
  output: String(t.output),
  unknownInput: String(t.unknownInput),
  unknownOutput: String(t.unknownOutput),
});
const model = (m: Total['main'] | Total['subagents']) => ({
  steps: String(m.steps),
  attempts: String(m.attempts),
  errors: String(m.errors),
  tools: String(m.tools),
  tokens: tokens(m.tokens),
});
function totals(t: Total): NonNullable<CabinetReport['total']> {
  return {
    requests: String(t.requests),
    images: String(t.imageRequests),
    web: String(t.webRequests),
    quota: String(t.quotaDenied),
    queueFull: String(t.queueFull),
    flood: String(t.floodDenied),
    expired: String(t.expired),
    interrupted: String(t.interrupted),
    waitingMs: t.waiting.averageMs,
    processingMs: t.processing.averageMs,
    delivered: String(t.delivery.delivered),
    partial: String(t.delivery.partial),
    unknown: String(t.delivery.unknown),
    failed: String(t.delivery.failed),
    main: model(t.main),
    subagents: model(t.subagents),
    started: String(t.subagents.started),
    finished: String(t.subagents.finished),
    tokens: tokens(t.tokens),
    background: {
      input: String(t.background.summary.input + t.background.profileUpdate.input),
      output: String(t.background.summary.output + t.background.profileUpdate.output),
      unknownInput: String(
        t.background.summary.unknownInput + t.background.profileUpdate.unknownInput,
      ),
      unknownOutput: String(
        t.background.summary.unknownOutput + t.background.profileUpdate.unknownOutput,
      ),
    },
    initiative: tokens(t.initiative.tokens),
    initiativeDelivered: String(t.initiative.delivered),
  };
}
export function cabinetReports(options: {
  storage: Storage;
  authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  clock?: () => number;
}) {
  const metrics = chatRequestMetricsStore(options.storage);
  return async (
    actor: UserId,
    target: Pick<ConnectionScope, 'chatId' | 'generation'>,
    period: CabinetPeriod,
  ): Promise<CabinetResult> => {
    if (!options.authorization.checkInstallationOwner(actor, 'usage.read').allowed)
      return { ok: false, error: 'forbidden' };
    let media: ReturnType<typeof readMediaBuckets> | undefined;
    let split: ReturnType<typeof readMediaTokens> | undefined;
    const r = calendarMetrics(period, (options.clock ?? Date.now)(), (grain, from, through) => {
      const snapshot = metrics.cabinetSnapshot(target, grain, from, through);
      media = snapshot.media;
      split = snapshot.split;
      return snapshot.base;
    });
    if (!media || !split) return { ok: false, error: 'unavailable' };
    const grouped = new Map<
      string,
      { event: MediaActivity; count: number; duration: number; measured: number }
    >();
    for (const row of media.rows) {
      const key = [row.operation, row.source, row.outcome].join('/');
      const item = grouped.get(key) ?? {
        event: {
          operation: row.operation,
          outcome: row.outcome,
          ...(row.source && { source: row.source }),
        },
        count: 0,
        duration: 0,
        measured: 0,
      };
      item.count += row.count;
      item.duration += row.durationTotal;
      item.measured += row.measured;
      grouped.set(key, item);
    }
    const requestsStartedAt = media.requestsStartedAt;
    const value: CabinetReport = {
      split,
      period,
      granularity: r.granularity,
      from: r.from,
      through: r.through,
      startedAt: r.startedAt,
      requestsStartedAt: media.requestsStartedAt,
      operationsStartedAt: media.startedAt,
      points: r.points.map(({ at, values }, i) => {
        const end = r.points[i + 1]?.at ?? r.through + 1;
        const measured = requestsStartedAt !== null && requestsStartedAt < end;
        return {
          at,
          requests: values ? String(values.requests) : null,
          images: values && measured ? String(values.imageRequests) : null,
          web: values && measured ? String(values.webRequests) : null,
          waiting:
            values?.waiting.averageMs == null ? null : String(Math.round(values.waiting.averageMs)),
          processing:
            values?.processing.averageMs == null
              ? null
              : String(Math.round(values.processing.averageMs)),
          errors: values ? String(values.main.errors + values.subagents.errors) : null,
          quota: values ? String(values.quotaDenied) : null,
          partial: values ? String(values.delivery.partial) : null,
          unknown: values ? String(values.delivery.unknown) : null,
          tokens: values ? String(values.tokens.total) : null,
          incomplete: values?.tokens.incomplete ?? false,
        };
      }),
      total: r.total ? totals(r.total) : null,
      operations: [...grouped.values()].map((v) => ({
        ...v.event,
        count: v.count,
        meanMs: v.measured ? v.duration / v.measured : null,
      })),
    };
    return { ok: true, value };
  };
}
