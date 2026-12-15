export const replyActions = {
  version: 110, name: 'reply-actions',
  sql: `
CREATE TABLE reply_actions(
  action_id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  question_id INTEGER NOT NULL UNIQUE, target_id INTEGER NOT NULL, source_id INTEGER,
  operation TEXT NOT NULL CHECK(operation IN ('react','remove','sticker','edit','card','map','choice','attachments','pin_confirmation')),
  state TEXT NOT NULL CHECK(state IN ('pending','confirmed','rejected','unknown')),
  version INTEGER, receipt TEXT, arguments TEXT, next_check INTEGER,
  FOREIGN KEY(question_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(target_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(source_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE,
  CHECK((state IN ('pending','unknown'))=(arguments IS NOT NULL))
) STRICT;
CREATE UNIQUE INDEX reply_action_pending ON reply_actions(chat_id,generation,target_id)
  WHERE state IN ('pending','unknown') AND operation IN ('edit','react','remove');
CREATE INDEX reply_action_checks ON reply_actions(chat_id,generation,next_check)
  WHERE state IN ('pending','unknown');
CREATE INDEX reply_action_target ON reply_actions(chat_id,generation,target_id,operation);
CREATE TABLE ordinary_replies(
  response_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL, author TEXT NOT NULL,
  parent TEXT, version INTEGER NOT NULL, digest TEXT NOT NULL,
  FOREIGN KEY(response_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER reply_source_delete BEFORE DELETE ON messages BEGIN
  DELETE FROM reply_actions WHERE arguments IS NOT NULL
    AND EXISTS (SELECT 1 FROM json_each(arguments,'$.ids') WHERE value=OLD.id);
END;
CREATE TRIGGER reply_hide AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
  DELETE FROM ordinary_replies WHERE response_id=NEW.message_id;
  DELETE FROM reply_actions WHERE NEW.message_id IN (question_id,target_id,source_id)
    OR EXISTS (SELECT 1 FROM json_each(arguments,'$.ids') WHERE value=NEW.message_id);
END;
CREATE TRIGGER reply_hidden AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
  DELETE FROM ordinary_replies WHERE response_id=NEW.message_id;
  DELETE FROM reply_actions WHERE NEW.message_id IN (question_id,target_id,source_id)
    OR EXISTS (SELECT 1 FROM json_each(arguments,'$.ids') WHERE value=NEW.message_id);
END;
CREATE TRIGGER reply_delete AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
  DELETE FROM ordinary_replies WHERE response_id=NEW.message_id;
  DELETE FROM reply_actions WHERE NEW.message_id IN (question_id,target_id,source_id)
    OR EXISTS (SELECT 1 FROM json_each(arguments,'$.ids') WHERE value=NEW.message_id);
END;
CREATE TRIGGER reply_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
  DELETE FROM ordinary_replies WHERE response_id=NEW.message_id;
  DELETE FROM reply_actions WHERE NEW.message_id IN (question_id,target_id,source_id)
    OR EXISTS (SELECT 1 FROM json_each(arguments,'$.ids') WHERE value=NEW.message_id);
END;
`,
} as const;
