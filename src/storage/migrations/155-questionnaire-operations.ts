export const questionnaireOperations = {
  version: 155, name: 'questionnaire-operations',
  sql: `
CREATE TABLE questionnaire_operations(
 generation INTEGER NOT NULL REFERENCES chat_connections(generation) ON DELETE CASCADE,
 request INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 source INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 action TEXT NOT NULL CHECK(action IN ('save','edit','picture')),
 recorded INTEGER NOT NULL CHECK(recorded>0),
 partial INTEGER NOT NULL CHECK(partial IN (0,1)),
 ordered_revision INTEGER CHECK(ordered_revision IS NULL OR (action='save' AND ordered_revision>0)),
 UNIQUE(generation,source,action)
) STRICT;

CREATE INDEX questionnaire_operation_source ON questionnaire_operations(source);
CREATE TRIGGER questionnaire_operation_hide AFTER INSERT ON personal_hidden_messages BEGIN
 DELETE FROM questionnaire_operations WHERE request=NEW.message_id OR source=NEW.message_id;
END;
`,
} as const;
