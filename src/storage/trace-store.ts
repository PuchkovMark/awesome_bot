import { recordDelivery } from './tool-activity';
import { readRouting } from './routing-diagnostics';
import { briefDiagnostics, fitDiagnostics } from '../contracts/reply-diagnostics';
import { historyBounds } from './history-retention-store';
import type { TraceEvent } from '../core/response-tracing/metrics';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import type { LifecycleBackend } from './lifecycle-store';
import type { TraceConfig } from '../core/response-tracing/config';
import type { TracePayload, TraceRecord, TracePublication } from './trace-types';
import type { QueueWork } from './queue-types';
import { encodeTrace } from './trace-validation';
import { requireInput, timestamp } from './validation';
export function initialTrace(route: TracePayload['route'] = null): TracePayload {
  return {
    model: { name: null, invoked: 'no' },
    prompt: null,
    context: null,
    summary: {
      steps: 0,
      attempts: 0,
      attemptsPerStep: [],
      durationMs: 0,
      usage: {
        input: { knownTokens: 0, unknownAttempts: 0, overflowed: false },
        output: { knownTokens: 0, unknownAttempts: 0, overflowed: false },
      },
    },
    route:
      route && route.kind !== 'initiative'
        ? { kind: route.kind, mode: route.mode, isGroupChat: route.isGroupChat }
        : route,
    resultKind: null,
    preparationFailure: null,
    publication: {
      rowId: 'silent_outcome',
      tableVersion: 1,
      reaction: 'silence',
      status: 'pending_checks',
      reason: 'none',
    },
    degraded: false,
    degradation: 'none',
    tools: [],
  };
}
export function minimalTrace(
  p: TracePayload,
  reason: 'write_failed' | 'size_exceeded',
): TracePayload {
  return {
    ...p,
    ...(p.diagnostics && { diagnostics: briefDiagnostics(p.diagnostics) }),
    context: null,
    tools: [],
    degraded: true,
    degradation: reason,
  };
}
function immutable<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(immutable);
    Object.freeze(value);
  }
  return value;
}
export function traceRecord(
  db: Database,
  scope: ConnectionScope,
  id: number | undefined,
  now = Date.now(),
  deliveredOnly = false,
): TraceRecord | null {
  const delivered = deliveredOnly
    ? "AND finished_at IS NOT NULL AND json_extract(payload,'$.publication.reaction')='answer' AND json_extract(payload,'$.publication.status')='delivered'"
    : '';
  const bounds = historyBounds(db, scope.chatId, now);
  const r = db
    .prepare(
      `SELECT job_id AS jobId,message_id AS messageId,generation,started_at AS startedAt,finished_at AS finishedAt,expires_at AS expiresAt,outcome,payload FROM response_traces WHERE chat_id=? AND generation=? AND expires_at>? AND EXISTS(SELECT 1 FROM personal_visible_messages m
   WHERE m.chat_id=response_traces.chat_id AND m.id=response_traces.message_id AND m.id>? AND m.timestamp>?) ${delivered} ${id === undefined ? 'ORDER BY job_id DESC LIMIT 1' : 'AND job_id=?'}`,
    )
    .get(
      scope.chatId,
      scope.generation,
      now,
      bounds.clearedThrough,
      bounds.expiredThrough,
      ...(id === undefined ? [] : [id]),
    ) as (Omit<TraceRecord, 'payload'> & { payload: string }) | undefined;
  return r ? immutable({ ...r, payload: JSON.parse(r.payload) as TracePayload }) : null;
}
export function startTrace(
  db: Database,
  w: QueueWork,
  c: Pick<TraceConfig, 'maxRecordBytes' | 'retentionDays'>,
  now = Date.now(),
) {
  timestamp(now + c.retentionDays * 86400000);
  db.prepare(
    'INSERT INTO response_traces(job_id,chat_id,generation,message_id,started_at,expires_at,payload) VALUES(?,?,?,?,?,?,?)',
  ).run(
    w.id,
    w.scope.chatId,
    w.scope.generation,
    w.messageId,
    now,
    now + c.retentionDays * 86400000,
    encodeTrace(initialTrace(w.route), c.maxRecordBytes),
  );
}
export function createTraceBackend(lifecycle: LifecycleBackend) {
  let config: Pick<TraceConfig, 'maxRecordBytes' | 'retentionDays'> = {
    maxRecordBytes: 65536,
    retentionDays: 7,
  };
  let report: (event: TraceEvent) => void = () => {};
  return {
    observe(fn: (event: TraceEvent) => void) {
      report = fn;
    },
    report(event: TraceEvent) {
      report(event);
    },
    configure(c: TraceConfig) {
      config = c;
    },
    config() {
      return config;
    },
    routing(scope: ConnectionScope, messageId: number, now = Date.now()) {
      return lifecycle.transaction(scope, (db) => readRouting(db, scope, messageId, now) ?? null);
    },
    get(scope: ConnectionScope, id?: number) {
      if (id !== undefined) requireInput(Number.isSafeInteger(id) && id > 0);
      return lifecycle.transaction(scope, (db) => traceRecord(db, scope, id));
    },
    deliveredAnswer(scope: ConnectionScope, id?: number) {
      if (id !== undefined) requireInput(Number.isSafeInteger(id) && id > 0);
      return lifecycle.transaction(scope, (db) => traceRecord(db, scope, id, Date.now(), true));
    },
    prune(scope: ConnectionScope, now: number, limit = 100) {
      timestamp(now);
      requireInput(Number.isSafeInteger(limit) && limit > 0 && limit <= 1000);
      return lifecycle.transaction(scope, (db) => {
        const routingDeleted = db
          .prepare(
            'DELETE FROM routing_diagnostics WHERE message_id IN (SELECT message_id FROM routing_diagnostics WHERE chat_id=? AND generation=? AND expires_at<=? LIMIT ?)',
          )
          .run(scope.chatId, scope.generation, now, limit).changes;
        const deleted = db
          .prepare(
            'DELETE FROM response_traces WHERE job_id IN (SELECT job_id FROM response_traces WHERE chat_id=? AND generation=? AND expires_at<=? LIMIT ?)',
          )
          .run(scope.chatId, scope.generation, now, limit).changes;
        return {
          deleted,
          more:
            routingDeleted === limit ||
            !!db
              .prepare(
                'SELECT 1 FROM response_traces WHERE chat_id=? AND generation=? AND expires_at<=? LIMIT 1',
              )
              .get(scope.chatId, scope.generation, now),
        };
      });
    },
    publication(
      scope: ConnectionScope,
      id: number,
      pub: TracePublication,
      minimal = false,
      deliveryMedia: readonly import('../contracts/media-activity').MediaActivity[] = [],
      confirmation?: {
        parts: number;
        localMeme?: boolean;
        fileOutcome?: 'ok' | 'failed' | 'unknown';
        topicConfirmed: boolean;
        wordingMs?: number;
        deliveryMs?: number;
        review?: NonNullable<TracePayload['diagnostics']>['review'];
      },
    ) {
      return lifecycle.transaction(scope, (db) => {
        const row = db
          .prepare(
            'SELECT payload FROM response_traces WHERE job_id=? AND chat_id=? AND generation=? AND finished_at IS NOT NULL',
          )
          .get(id, scope.chatId, scope.generation) as { payload: string } | undefined;
        if (!row) return false;
        const p = JSON.parse(row.payload) as TracePayload;
        for (const event of deliveryMedia) {
          if (event.operation !== 'delivered_photo' && event.operation !== 'delivered_slide')
            continue;
          const source =
            confirmation?.localMeme && event.operation === 'delivered_photo'
              ? 'meme'
              : (event.source ?? '');
          recordDelivery(db, id, event.operation, source, event.outcome, Date.now());
        }
        if (confirmation?.fileOutcome)
          recordDelivery(db, id, 'delivered_document', '', confirmation.fileOutcome, Date.now());
        const json = encodeTrace(
          {
            ...(minimal ? minimalTrace(p, 'write_failed') : p),
            ...(confirmation &&
              p.diagnostics && {
                diagnostics: fitDiagnostics({
                  ...p.diagnostics,
                  ...(confirmation.review && { review: confirmation.review }),
                  parts: confirmation.parts,
                  ...(confirmation.wordingMs !== undefined && {
                    wordingMs: confirmation.wordingMs,
                  }),
                  ...(confirmation.deliveryMs !== undefined && {
                    deliveryMs: confirmation.deliveryMs,
                  }),
                  topic: confirmation.topicConfirmed
                    ? 'confirmed'
                    : p.diagnostics.topic === 'pending' && pub.status !== 'allowed'
                      ? 'unavailable'
                      : p.diagnostics.topic,
                }),
              }),
            publication: p.publication.feedback
              ? { feedback: p.publication.feedback, ...pub }
              : pub,
            ...(!minimal &&
              deliveryMedia.length && {
                media: [...(p.media ?? []).slice(0, 96 - deliveryMedia.length), ...deliveryMedia],
              }),
          },
          config.maxRecordBytes,
        );
        return (
          db.prepare('UPDATE response_traces SET payload=? WHERE job_id=?').run(json, id)
            .changes === 1
        );
      });
    },
  };
}
export type TraceBackend = ReturnType<typeof createTraceBackend>;
const backends = new WeakMap<object, TraceBackend>();
export function registerTraces(s: object, b: TraceBackend) {
  backends.set(s, b);
}
export function traceBackend(s: object): TraceBackend {
  const b = backends.get(s);
  if (!b) throw new TypeError('Tracing: unavailable');
  return b;
}
