import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import { requireInput } from './validation';

export function recordQuestionnaireShow(
  db: Database,
  scope: ConnectionScope,
  receipt: number,
  presentation: string,
  stage: 'warning' | 'questions',
) {
  db.prepare('INSERT INTO questionnaire_show_receipts VALUES(?,?,?,?,?)').run(
    scope.chatId,
    scope.generation,
    receipt,
    presentation,
    stage,
  );
}

export function bindQuestionnaireInput(
  db: Database,
  scope: ConnectionScope,
  attempt: string,
  messageId: number,
  invitation?: { receipt: number; opened: boolean },
) {
  const saved = db
    .prepare(
      `INSERT INTO questionnaire_answer_evidence(message_id,presentation,invitation,opened)
    SELECT ?,presentation,?,? FROM questionnaire_progress WHERE chat_id=? AND generation=? AND attempt=?`,
    )
    .run(
      messageId,
      invitation?.receipt ?? null,
      Number(invitation?.opened ?? false),
      scope.chatId,
      scope.generation,
      attempt,
    );
  requireInput(saved.changes === 1);
}

export function recordQuestionnaireResult(
  db: Database,
  id: number,
  positions: number,
  skipped = false,
) {
  const outcome = positions ? 'answers' : skipped ? 'skipped' : 'unclassified';
  const result = db
    .prepare(
      "UPDATE questionnaire_answer_evidence SET outcome=?,positions=? WHERE message_id=? AND outcome='pending'",
    )
    .run(outcome, positions, id);
  requireInput(result.changes === 1);
}
