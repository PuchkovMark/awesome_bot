import type { ConnectionScope } from '../../contracts/index';
import { lifecycleBackend } from '../../storage/lifecycle-store';
import { actionsAllowed } from '../../storage/action-guards';
import { confirmCorrection } from '../../storage/ordinary-replies';
import { recordPinRequest } from '../../storage/pin-requests';
import { recordReplyCard } from '../../storage/reply-cards';
import { checkReplyAction, finishReplyAction, replySourceIds } from '../../storage/reply-actions';
import { recordActionMessage, type ActionRuntime } from './choice-publication';

export function createReplyController(runtime: ActionRuntime) {
  const { storage, adapter, signal } = runtime;
  const lifecycle = lifecycleBackend(storage);
  return {
    async sweep(scope: ConnectionScope) {
      const port = adapter.actions;
      if (!port || signal.aborted || !runtime.current(scope) || !actionsAllowed(storage, scope))
        return;
      const action = lifecycle.transaction(scope, (db) => checkReplyAction(db, scope, Date.now()));
      if (!action) return;
      const { request } = action;
      const ids = replySourceIds(action);
      const allowed = () =>
        !signal.aborted && runtime.current(scope) && actionsAllowed(storage, scope, ids);
      // Запрос без права повторной доставки, в том числе при потере самого журнала шлюза.
      const result = await port.perform(
        scope,
        { ...request, reconcileOnly: true },
        allowed,
        signal,
      );
      if (result.status === 'unknown' || !allowed()) return;
      const published = request.kind === 'publish' || request.kind === 'sticker';
      const receipt = result.messageId ?? (!published ? request.target : undefined);
      if (
        result.status === 'confirmed' &&
        (!receipt ||
          (published ? receipt === request.target : receipt !== request.target) ||
          (request.kind === 'edit' && (!request.version || result.version !== request.version + 1)))
      )
        return;
      lifecycle.transaction(scope, (db) => {
        if (
          !finishReplyAction(db, scope, action, result.status, receipt, result.version) ||
          result.status !== 'confirmed'
        )
          return;
        if (action.operation === 'edit' && result.version)
          confirmCorrection(db, scope, action, result.version);
        if (published)
          recordActionMessage(db, runtime, scope, { ...request, text: action.text }, receipt!, ids);
        if (
          action.pin &&
          published &&
          action.pin.until > Date.now() &&
          action.pin.revision === lifecycle.revision(scope)
        )
          recordPinRequest(db, scope, action.pin, receipt!);
        if (action.card && published)
          recordReplyCard(db, scope, receipt!, action.question, action.text, action.card);
      });
    },
  };
}
