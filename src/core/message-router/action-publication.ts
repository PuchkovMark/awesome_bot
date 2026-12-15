import type { Database } from 'better-sqlite3';
import type { ActionPort, ChatAction, UserId } from '../../contracts/index';
import type { PublicationRequest, PublicationResult } from './publication-service';

/** Подготовлено доверенной операцией текущего хода. Никаких вызовов при генерации ответа. */
export interface ActionPublication {
  readonly text: string;
  /** Без запроса доставка остаётся у обычного текстового канала. */
  readonly request?: ChatAction;
  readonly fallback?: string;
  readonly allow?: () => boolean | Promise<boolean>;
  readonly attempted?: (db: Database) => boolean;
  readonly failed?: (db: Database, status: 'unknown' | 'rejected') => void;
  readonly confirmed?: (db: Database, messageId: string, version: number) => void;
}

export interface ActionSender {
  readonly port: ActionPort;
  readonly author: UserId;
}

export async function publishAction(
  sender: ActionSender,
  action: ActionPublication,
  input: PublicationRequest,
  transaction: <T>(fn: (db: Database) => T) => T,
  confirmation: (messageId: string, version: number) => void,
  fallback: (text: string) => Promise<PublicationResult>,
): Promise<PublicationResult> {
  const request = action.request;
  const failed = { kind: 'failed', confirmedParts: 0 } as const;
  if (!request || input.kind !== 'answer' || input.text !== action.text) return failed;
  const allow = async () =>
    !input.signal.aborted &&
    (await input.allow()) &&
    (!action.allow || (await action.allow())) &&
    input.isCurrent() &&
    (input.beforeSend?.() ?? true);
  if (!(await allow()) || (action.attempted && !transaction(action.attempted))) return failed;
  const result = await sender.port
    .perform(input.scope, request, allow, input.signal)
    .catch(() => ({ status: 'unknown' }) as const);
  if (result.status !== 'confirmed') {
    const status = result.status;
    if (action.failed && input.isCurrent()) transaction((db) => action.failed!(db, status));
    if (result.status === 'unknown') return { kind: 'unknown' };
    if (action.fallback && (await input.allow()) && input.isCurrent())
      return fallback(action.fallback);
    return failed;
  }
  if (!input.isCurrent()) return { kind: 'unknown' };
  const published = request.kind === 'publish' || request.kind === 'sticker';
  const messageId = result.messageId ?? (!published ? request.target : undefined);
  if (
    !messageId ||
    (published && messageId === input.replyToMessageId) ||
    (!published && messageId !== request.target)
  )
    return { kind: 'unknown' };
  if (published) {
    input.confirmPart(
      {
        messageId,
        userId: sender.author,
        authorName: '',
        text: input.text,
        timestamp: Date.now(),
        ...(request.target && { replyToMessageId: request.target }),
      },
      true,
    );
  } else confirmation(messageId, result.version ?? 1);
  return { kind: 'delivered', confirmedParts: 1 };
}
