import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import { requireInput } from './validation';

type Operation = 'save' | 'edit' | 'picture';
interface QuestionnaireChange {
  readonly request: number;
  readonly source: number;
  readonly action: Operation;
  readonly recorded: number;
  readonly partial: boolean;
  readonly orderedRevision?: number;
}

export function readQuestionnaireChange(
  db: Database,
  scope: ConnectionScope,
  source: number,
  action: Operation,
) {
  const row = db
    .prepare(
      `SELECT o.request,o.recorded,o.partial FROM questionnaire_operations o
 JOIN chat_connections c ON c.generation=o.generation
 WHERE c.chat_id=? AND o.generation=? AND o.source=? AND o.action=?`,
    )
    .get(scope.chatId, scope.generation, source, action) as
    { request: number; recorded: number; partial: number } | undefined;
  if (row) return { request: row.request, recorded: row.recorded, partial: row.partial === 1 };
}

// Квитанция создаётся в той же транзакции, что и проверенные изменения.
export function recordQuestionnaireChange(
  db: Database,
  scope: ConnectionScope,
  change: QuestionnaireChange,
) {
  requireInput(db.inTransaction);
  const { request, source, action, recorded, partial } = change;
  const result = db
    .prepare(
      `INSERT INTO questionnaire_operations(generation,request,source,action,recorded,partial,ordered_revision)
 SELECT c.generation,r.id,s.id,?,?,?,? FROM chat_connections c
 JOIN messages r ON r.chat_id=c.chat_id AND r.id=? AND r.role='user'
 JOIN messages s ON s.chat_id=c.chat_id AND s.id=? AND s.role='user'
 WHERE c.chat_id=? AND c.generation=? AND c.state='active'`,
    )
    .run(
      action,
      recorded,
      Number(partial),
      change.orderedRevision ?? null,
      request,
      source,
      scope.chatId,
      scope.generation,
    );
  requireInput(result.changes === 1);
}
