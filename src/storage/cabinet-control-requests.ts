import { createHash, randomBytes } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { UserId } from '../contracts/identifiers';
import {
  preparingControl,
  type ControlChange,
  type ControlOutcome,
  type ControlStatus,
  type OperationResult,
} from '../contracts/cabinet-controls';
export function controlHash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url');
}
/** Существующие локальные квитанции должны пережить обновление кабинета. */
export function controlBinding(session: string | undefined, view: 'local' | 'owner') {
  if (!session || !/^[a-zA-Z0-9_-]{43}$/.test(session)) return;
  return view === 'owner' ? controlHash(['owner', session]) : session;
}
export type Outcome = ControlOutcome['result'];
interface Entry {
  binding: string;
  fingerprint: string;
  created_at: number;
  ticket: string | null;
  outcome: Outcome;
}
export function linkControlResult(db: Database, requestId: string, target: OperationResult) {
  db.prepare(
    'UPDATE cabinet_control_requests SET result_kind=?,result_id=? WHERE request_id=?',
  ).run(target.kind, target.id, requestId);
}
export function controlResult(
  db: Database,
  q: ControlStatus | ControlChange,
  result: Outcome,
  proof: string | null = null,
): ControlOutcome {
  if (result === 'done' && q.withResult) {
    const target = db
      .prepare(
        'SELECT result_kind AS kind,result_id AS id FROM cabinet_control_requests WHERE request_id=? AND result_kind IS NOT NULL AND result_id IS NOT NULL',
      )
      .get(q.requestId) as OperationResult | undefined;
    if (target) return { result, proof: null, target };
  }
  return { result, proof };
}
export function controlRequest(
  db: Database,
  actor: UserId,
  session: string,
  q: ControlStatus | ControlChange,
  now: number,
  apply: (change: ControlChange) => Outcome,
  prepare: (change: ControlChange) => Outcome,
): ControlOutcome {
  const { chatId, generation, requestId } = q;
  const identity = controlHash([actor, session, chatId, generation]);
  const row = db
    .prepare('SELECT * FROM cabinet_control_requests WHERE request_id=?')
    .get(requestId) as Entry | undefined;
  function result(result: Outcome, ticket: string | null = null) {
    return controlResult(db, q, result, ticket);
  }
  if (row && row.binding !== identity) return result('invalid');
  if (!('action' in q)) return result(row?.outcome ?? 'absent');
  const fingerprint = controlHash([q.expected, q.action]);
  if (row) {
    if (row.fingerprint !== fingerprint) return result('invalid');
    if (row.outcome !== 'prepared') return result(row.outcome);
    if (now < row.created_at || now >= row.created_at + 300000) return result('conflict');
    if (preparingControl(q)) return result('prepared', row.ticket);
    if (!q.ticket || row.ticket !== q.ticket) return result('invalid');
  } else {
    if (q.ticket !== null) return result('invalid');
    const ticket = preparingControl(q) ? randomBytes(24).toString('base64url') : null;
    db.prepare(
      'INSERT INTO cabinet_control_requests(request_id,chat_id,generation,binding,fingerprint,ticket,created_at,outcome) VALUES(?,?,?,?,?,?,?,?)',
    ).run(
      requestId,
      chatId,
      generation,
      identity,
      fingerprint,
      ticket,
      now,
      ticket ? 'prepared' : 'working',
    );
    if (ticket) {
      const state = prepare(q);
      if (state === 'prepared') return result('prepared', ticket);
      db.prepare(
        'UPDATE cabinet_control_requests SET outcome=?,ticket=NULL WHERE request_id=?',
      ).run(state, requestId);
      return result(state);
    }
  }
  const outcome = apply(q);
  db.prepare('UPDATE cabinet_control_requests SET outcome=?,ticket=NULL WHERE request_id=?').run(
    outcome,
    requestId,
  );
  return result(outcome);
}
