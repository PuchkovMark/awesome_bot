export const cabinetPolls = {
  version: 125,
  name: 'cabinet-polls',
  sql: `
CREATE TABLE cabinet_polls (
 publication INTEGER PRIMARY KEY REFERENCES chat_polls(question_id) ON DELETE CASCADE,
 request_id TEXT NOT NULL UNIQUE REFERENCES cabinet_control_requests(request_id) ON DELETE CASCADE,
 author_id TEXT NOT NULL
) STRICT;
CREATE TRIGGER cabinet_poll_privacy AFTER UPDATE OF confirmed_at ON personal_deletions WHEN NEW.confirmed_at IS NOT NULL BEGIN
 DELETE FROM chat_polls WHERE chat_id=NEW.chat_id AND generation=NEW.generation
  AND question_id IN (SELECT publication FROM cabinet_polls WHERE author_id=NEW.user_id);
END;
`,
} as const;
