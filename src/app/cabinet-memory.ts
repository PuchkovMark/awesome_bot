import type { ControlContext } from './cabinet-controls';
import { ownerControl, preparingControl, type ControlChange } from '../contracts/cabinet-controls';
import { historyBounds, historyClearStore } from '../storage/history-retention-store';
import type { Outcome } from '../storage/cabinet-control-requests';

export function historySnapshot({ db, scope, now }: Pick<ControlContext, 'db' | 'scope' | 'now'>) {
  const b = historyBounds(db, scope.chatId, now);
  return db
    .prepare(
      'SELECT count(*) FILTER(WHERE id>? AND timestamp>?) AS count,coalesce(max(id),0) AS through FROM messages WHERE chat_id=?',
    )
    .get(b.clearedThrough, b.expiredThrough, scope.chatId) as { count: number; through: number };
}
export function memory(ctx: ControlContext, q: ControlChange): Outcome {
  const { scope, actor, now, options } = ctx;
  const { action, requestId } = q;
  const prepare = preparingControl(q);
  if (!prepare && !q.ticket) return 'invalid';
  if (action.kind === 'clearHistory') {
    const store = historyClearStore(options.storage);
    const source = { origin: scope.chatId, initiator: actor, owner: ownerControl(q.operation) };
    if (prepare) {
      const current = historySnapshot(ctx);
      if (!current.count || current.count !== action.count || current.through !== action.through)
        return 'conflict';
    }
    const req = store.request(scope, source, 'cabinet-' + requestId, now, !prepare);
    if (!req || req.count !== action.count || req.state !== 'pending') return 'conflict';
    if (prepare) return 'prepared';
    return store.confirm(scope, source, req.code, now) ? 'done' : 'conflict';
  }
  return 'invalid';
}
