import type { ChatChoice, ConnectionScope } from '../../contracts/index';
import { placeReply } from '../../tools/reply-cards';
import { lifecycleBackend } from '../../storage/lifecycle-store';
import { readReplyCard } from '../../storage/reply-cards';
import { startReplyAction, finishReplyAction, type ReplyAction } from '../../storage/reply-actions';
import {
  performBackgroundAction,
  recordActionMessage,
  writeActionText,
  type ActionRuntime,
} from './choice-publication';

export async function chooseReplyCard(
  runtime: ActionRuntime,
  scope: ConnectionScope,
  event: ChatChoice,
) {
  if (event.purpose !== 'card' || event.version !== 1) return;
  const { adapter, storage } = runtime;
  const lifecycle = lifecycleBackend(storage);
  const read = () =>
    lifecycle.transaction(scope, (db) => readReplyCard(db, scope, event.userId, event.messageId));
  const initial = read();
  if (!initial?.buttons || initial.consumed || initial.used) return;
  const item = initial.items[Math.floor((event.index - 1) / 2)];
  if (!item) return;
  const caps = await adapter.capabilities({ chatId: scope.chatId, userId: event.userId });
  if (
    caps.context.chatId !== scope.chatId ||
    (caps.context.userId && caps.context.userId !== event.userId) ||
    caps.support.send !== 'supported' ||
    caps.support.reply !== 'supported' ||
    !runtime.current(scope)
  )
    return;
  const map = event.index % 2 === 0 && caps.support.map === 'supported';
  const { text, point } = placeReply(initial.items, item, map);
  const { id, receipt, ids } = initial;
  const same = (claimed: boolean) => {
    const current = read();
    return (
      current?.id === id &&
      !!current.used === claimed &&
      !current.consumed &&
      current.digest === initial.digest &&
      JSON.stringify(current.items) === JSON.stringify(initial.items)
    );
  };
  let claimed = false;
  const prepared = await writeActionText(
    runtime,
    scope,
    {
      id: 'card-choice-' + scope.generation + '-' + id,
      kind: 'publish',
      purpose: 'reply',
      target: receipt,
      userId: event.userId,
      text,
      ...point,
    },
    [id, ...ids],
    () => same(claimed),
  );
  if (!prepared) return;
  const action: ReplyAction = {
    operation: 'choice',
    question: id,
    target: id,
    text: prepared.request.text,
    ids,
    request: prepared.request,
  };
  claimed = lifecycle.transaction(scope, (db) => {
    if (!prepared.current() || !startReplyAction(db, scope, action)) return false;
    db.prepare('UPDATE reply_cards SET used=1 WHERE answer_id=? AND used=0').run(id);
    db.prepare('DELETE FROM group_choices WHERE question=? AND consumed IS NULL').run(id);
    return true;
  });
  if (!claimed) return;
  const result = await performBackgroundAction(
    runtime,
    scope,
    id,
    action.request,
    prepared.current,
  );
  if (!runtime.current(scope)) return;
  lifecycle.transaction(scope, (db) => {
    if (result.status === 'confirmed' && (!result.messageId || result.messageId === receipt))
      return;
    if (!finishReplyAction(db, scope, action, result.status, result.messageId, result.version))
      return;
    if (result.status === 'confirmed')
      recordActionMessage(db, runtime, scope, action.request, result.messageId!, ids);
  });
}
