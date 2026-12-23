import type { Database } from 'better-sqlite3';
import type {
  ActionResult,
  ChannelAdapter,
  ChatAction,
  ConnectionScope,
  UserId,
} from '../../contracts/index';
import type { Storage } from '../../storage/index';
import { noticeBackend } from '../../storage/notice-store';
import { personalDataStore } from '../../storage/personal-data-store';
import { chatControlStore } from '../../storage/chat-control-store';
import type { ResponsePublication, ResponsePublicationBudget } from '../../storage/queue-types';
import { actionsAllowed } from '../../storage/action-guards';

export interface ActionRuntime {
  storage: Storage;
  adapter: ChannelAdapter;
  author: UserId;
  current: (scope: ConnectionScope) => boolean;
  budget: () => ResponsePublicationBudget | undefined;
  admin: (scope: ConnectionScope, id: UserId) => Promise<boolean>;
  signal: AbortSignal;
}

export function recordActionMessage(
  db: Database,
  runtime: ActionRuntime,
  scope: ConnectionScope,
  request: ChatAction,
  messageId: string,
  sources: readonly number[],
) {
  noticeBackend(runtime.storage).recordAnswer(
    scope,
    { messageId, userId: runtime.author, authorName: '', timestamp: Date.now() },
    request.text!,
    request.target,
    () => runtime.current(scope),
    request.attachments?.length ?? (request.kind === 'sticker' ? 1 : undefined),
  );
  personalDataStore(runtime.storage).recordAnswerSources(db, scope, messageId, sources);
}

/** Кнопка и фоновая правка обходят очередь ответов. Адресат, действие и кнопки
 * остаются у приложения. В хранилище попытки записывается уже готовый текст. */
export async function writeActionText(
  runtime: ActionRuntime,
  scope: ConnectionScope,
  request: ChatAction,
  sources: readonly number[],
  current: () => boolean,
  key = request.id,
) {
  const { signal, adapter, storage } = runtime;
  const allowed = () =>
    !signal.aborted &&
    runtime.current(scope) &&
    actionsAllowed(storage, scope, sources) &&
    current();
  const text = request.text;
  if (!text || request.reconcileOnly || !allowed()) return;
  const reply = await adapter.personaReplies?.({
    chatId: scope.chatId,
    scope,
    signal,
    kind: 'action',
    text,
    key,
    current: allowed,
  });
  if (
    reply?.origin !== 'model' ||
    reply.chatId !== scope.chatId ||
    !allowed() ||
    !reply.current() ||
    !reply.text.includes(text) ||
    reply.text.indexOf(text) !== reply.text.lastIndexOf(text)
  )
    return;
  return { request: { ...request, text: reply.text }, current: () => allowed() && reply.current() };
}

export async function performBackgroundAction(
  runtime: ActionRuntime,
  scope: ConnectionScope,
  source: number,
  request: ChatAction,
  current: () => boolean,
): Promise<ActionResult> {
  const { storage, adapter, signal } = runtime;
  const allowed = () =>
    !signal.aborted &&
    runtime.current(scope) &&
    actionsAllowed(storage, scope, [source]) &&
    current();
  const port = adapter.actions;
  if (!port || !allowed()) return { status: 'rejected' };
  const budget = runtime.budget();
  let meter: ResponsePublication | undefined;
  if (request.kind === 'publish' && !request.reconcileOnly) {
    const state = chatControlStore(storage).read(scope);
    if (!budget || state.mode === 'silent') return { status: 'rejected' };
    meter = {
      scope,
      messageId: source,
      key: 'action:' + request.id,
      route: { kind: 'reply', isGroupChat: true, mode: state.mode },
    };
    if (!budget.start(meter, allowed).allowed) return { status: 'rejected' };
  }
  let outcome: ActionResult = { status: 'unknown' };
  try {
    outcome = await port.perform(scope, request, allowed, signal);
    return outcome;
  } catch {
    return outcome;
  } finally {
    if (meter)
      budget!.finish(
        meter,
        outcome.status === 'confirmed'
          ? 'delivered'
          : outcome.status === 'rejected'
            ? 'failed'
            : 'unknown',
      );
  }
}
