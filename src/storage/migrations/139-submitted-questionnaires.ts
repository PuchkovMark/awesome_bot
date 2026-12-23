export const submittedQuestionnaires = {
  version: 139,
  name: 'submitted-questionnaires',
  sql: `
CREATE TABLE submitted_questionnaire_fields(
 fact_id INTEGER PRIMARY KEY REFERENCES profile_facts(id) ON DELETE CASCADE
) STRICT;

-- В прежней версии команда сохраняла поля от имени автора исходного сообщения.
INSERT INTO submitted_questionnaire_fields
SELECT f.id FROM profile_facts f
JOIN context_visible_messages s ON s.chat_id=f.chat_id AND s.platform_message_id=f.source_message_id
 AND s.user_id=f.user_id AND s.timestamp=f.source_at AND s.sender_bot=0 AND s.role='user'
 AND s.purpose='conversation' AND s.forwarded_sources IS NULL
WHERE f.source_kind='self' AND f.source_user_id=f.user_id AND f.change_kind='set'
 AND f.generation IS NOT NULL AND f.reliability='unverified' AND f.field_key NOT GLOB 'questionnaire:*'
 AND f.id>coalesce((SELECT fact_floor FROM connection_source_boundaries WHERE chat_id=f.chat_id),0)
 AND EXISTS (SELECT 1 FROM context_visible_messages c
 WHERE c.chat_id=s.chat_id AND c.reply_to_message_id=s.platform_message_id AND c.id>s.id
 AND c.timestamp<=f.created_at AND c.role='user' AND c.sender_bot=0 AND c.attachment_count=0
 AND c.forwarded_sources IS NULL AND trim(c.text)='/сохранить-анкету');

CREATE INDEX submitted_questionnaire_source ON profile_facts(chat_id,generation,user_id,source_message_id)
 WHERE change_kind='set' AND source_kind='self';
`,
} as const;
