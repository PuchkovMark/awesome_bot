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
    fallbackConfirmed?: (db: Database, messageId: string) => void;
    current?: () => boolean;
    allow?: () => Promise<boolean>;
    confirm?: (db: Database, messageId: string, version: number) => void;
  } = {},
) {
  const { storage, scope } = ctx;
  const ids = replySourceIds(action);
  const current = () => actionsAllowed(storage, scope, ids) && (options.current?.() ?? true);
  return actionReply(
    {
      text: action.text,
      request: action.request,
      ...(options.fallback && { fallback: options.fallback }),
      ...(options.fallbackConfirmed && { fallbackConfirmed: options.fallbackConfirmed }),
      allow: async () => current() && (!options.allow || (await options.allow())) && current(),
      attempted: (db) => current() && startReplyAction(db, scope, action),
      failed: (db, status) => {
        finishReplyAction(db, scope, action, status);
      },
      confirmed: (db, id, version) => {
        if (finishReplyAction(db, scope, action, 'confirmed', id, version))
          options.confirm?.(db, id, version);
      },
    },
    ids.filter((id) => id !== action.question),
    current,
  );
}
