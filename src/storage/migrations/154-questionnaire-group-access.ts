export const questionnaireGroupAccess = {
  version: 154, name: 'questionnaire-group-access',
  sql: `
-- ID участника и беседы могут совпасть. Сохраняем только ранее выданные
-- допуски, без повторного вывода видимости из состава беседы или текста.
CREATE TEMP TABLE saved_questionnaire_access (
  id INTEGER PRIMARY KEY, attempt TEXT NOT NULL
) STRICT;
INSERT INTO saved_questionnaire_access
SELECT id,questionnaire_public_attempt FROM profile_facts
WHERE questionnaire_public_attempt IS NOT NULL;

ALTER TABLE profile_facts DROP COLUMN questionnaire_public_attempt;
ALTER TABLE profile_facts ADD COLUMN questionnaire_public_attempt TEXT CHECK(
  questionnaire_public_attempt IS NULL OR (
    field_key GLOB 'questionnaire:*' AND source_kind='self'
    AND source_user_id=user_id AND change_kind='set' AND visibility='chat'
  )
);
UPDATE profile_facts AS f SET questionnaire_public_attempt=s.attempt
FROM saved_questionnaire_access s WHERE f.id=s.id;
DROP TABLE temp.saved_questionnaire_access;

DROP TRIGGER questionnaire_invitation_attempt_removed;
CREATE TRIGGER questionnaire_invitation_attempt_removed AFTER DELETE ON questionnaire_progress
BEGIN
  UPDATE greeting_members SET invitation_attempt=OLD.attempt
  WHERE user_id=OLD.user_id AND invited=1 AND invitation_attempt IS NULL AND window_id IN (
    SELECT id FROM greeting_windows WHERE (chat_id,generation)=(OLD.chat_id,OLD.generation)
      AND invitation_template IS NOT NULL
  );
END;
`,
} as const;
