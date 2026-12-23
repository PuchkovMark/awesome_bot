export const cabinetControlRequests = {
  version: 124,
  name: 'cabinet-control-requests',
  sql: `
CREATE TABLE cabinet_control_requests (
 request_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 binding TEXT NOT NULL, fingerprint TEXT NOT NULL, ticket TEXT, created_at INTEGER NOT NULL,
 outcome TEXT NOT NULL,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX cabinet_control_by_chat ON cabinet_control_requests(chat_id,generation);
CREATE TABLE cabinet_topic_targets (
 request_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 topic INTEGER NOT NULL, revision INTEGER NOT NULL,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE TABLE cabinet_control_versions (
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, revision INTEGER NOT NULL,activity INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(chat_id,generation),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
INSERT INTO cabinet_control_versions(chat_id,generation,revision) SELECT chat_id,generation,0 FROM chat_connections;
` + ['group_reminders','chat_polls','pin_requests'].flatMap(table =>
  ['insert','update','delete'].map(event => `
CREATE TRIGGER cabinet_activity_${table}_${event} AFTER ${event} ON ${table} BEGIN
 UPDATE cabinet_control_versions SET activity=activity+1 WHERE chat_id=${event==='delete'?'OLD':'NEW'}.chat_id AND generation=${event==='delete'?'OLD':'NEW'}.generation;
END;
`)).join('') + ['chats','chat_controls','chat_content_selections','questionnaire_revisions','chat_passport_sections','bot_admin_grants'].flatMap(table =>
  ['insert','update','delete'].map(event => `
CREATE TRIGGER cabinet_revision_${table}_${event} AFTER ${event} ON ${table} BEGIN
 INSERT INTO cabinet_control_versions(chat_id,generation,revision)
 SELECT chat_id,generation,1 FROM chat_connections WHERE chat_id=${event==='delete'?'OLD':'NEW'}.chat_id
 ON CONFLICT(chat_id,generation) DO UPDATE SET revision=revision+1;
END;
`)).join(''),
} as const;
