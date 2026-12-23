export const questionnaireCompletionEvidence = {
  version: 141,
  name: 'questionnaire-completion-evidence',
  sql: `
-- После отмены остаётся только непрозрачная отметка, чтобы ответ на старый список
-- не перешёл на другой показ. Тексты и идентификатор участника здесь не нужны.
CREATE TABLE questionnaire_show_receipts(
 chat_id TEXT NOT NULL,generation INTEGER NOT NULL,receipt INTEGER NOT NULL,
 presentation TEXT NOT NULL,stage TEXT NOT NULL CHECK(stage IN ('warning','questions')),
 PRIMARY KEY(chat_id,generation,receipt),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
INSERT OR IGNORE INTO questionnaire_show_receipts
 SELECT chat_id,generation,shown_message_id,presentation,'questions' FROM questionnaire_progress
 WHERE shown_message_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM questionnaire_invitation_parts p JOIN greeting_windows w ON w.id=p.window_id
  WHERE w.chat_id=questionnaire_progress.chat_id AND w.generation=questionnaire_progress.generation
   AND p.receipt=questionnaire_progress.shown_message_id);

CREATE TABLE questionnaire_answer_evidence(
 message_id INTEGER PRIMARY KEY REFERENCES questionnaire_inputs(message_id) ON DELETE CASCADE,
 presentation TEXT NOT NULL,invitation INTEGER,opened INTEGER NOT NULL CHECK(opened IN (0,1)),
 outcome TEXT NOT NULL DEFAULT 'pending' CHECK(outcome IN ('pending','answers','skipped','unclassified','released')),
 positions INTEGER NOT NULL DEFAULT 0 CHECK(positions>=0),
 CHECK((outcome='answers')=(positions>0))
) STRICT;
-- Старое задание без подтверждённого показа не может завершить новую попытку.
UPDATE questionnaire_progress SET state='paused',source_id=NULL WHERE state='processing';
`,
} as const;
