import type { ActionPublication } from '../core/message-router/action-answer';
import type { Database } from 'better-sqlite3';
import { actionReply, type ActionContext } from './chat-action';
import { actionsAllowed } from '../storage/action-guards';
import {
  startReplyAction,
  finishReplyAction,
  replySourceIds,
  type ReplyAction,
} from '../storage/reply-actions';

/** Одна терминальная форма на одно обращение. Подмена текстом возможна только при доказанном отказе. */
export function replyPublication(
  ctx: ActionContext,
  action: ReplyAction,
  options: {
    fallback?: string;
    fallbackConfirmed?: (db: Database, messageId: string, text: string) => void;
    current?: () => boolean;
    allow?: () => Promise<boolean>;
    confirm?: (db: Database, messageId: string, version: number, published: ReplyAction) => void;
  } = {},
) {
  const { storage, scope } = ctx;
  const ids = replySourceIds(action);
  const sameFallback = options.fallback === action.text;
  const current = () => actionsAllowed(storage, scope, ids) && (options.current?.() ?? true);
  const publication = (action: ReplyAction): ActionPublication => ({
    withWording: (text) =>
      publication({
        ...action,
        text,
        request: action.request.text ? { ...action.request, text } : action.request,
      }),
    text: action.text,
    request: action.request,
    ...(options.fallback && { fallback: sameFallback ? action.text : options.fallback }),
    ...(options.fallbackConfirmed && { fallbackConfirmed: options.fallbackConfirmed }),
    allow: async () => current() && (!options.allow || (await options.allow())) && current(),
    attempted: (db) => current() && startReplyAction(db, scope, action),
    failed: (db, status) => {
      finishReplyAction(db, scope, action, status);
    },
    confirmed: (db, id, version) => {
      if (finishReplyAction(db, scope, action, 'confirmed', id, version))
        options.confirm?.(db, id, version, action);
    },
  });
  return actionReply(
    publication(action),
    ids.filter((id) => id !== action.question),
    current,
  );
}
