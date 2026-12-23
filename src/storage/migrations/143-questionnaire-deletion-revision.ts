export const questionnaireDeletionRevision = {
  version: 143,
  name: 'questionnaire-deletion-revision',
  sql: `
ALTER TABLE questionnaire_management_prompts ADD COLUMN target_revision TEXT;
CREATE TRIGGER questionnaire_forget_revision AFTER UPDATE OF user_id ON questionnaire_management_prompts
WHEN NEW.user_id IS NULL AND NEW.target_revision IS NOT NULL BEGIN
  UPDATE questionnaire_management_prompts SET target_revision=NULL
  WHERE (chat_id,generation,receipt)=(NEW.chat_id,NEW.generation,NEW.receipt);
END;
`,
} as const;
