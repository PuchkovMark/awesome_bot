export const webAnswerSources = {
  version: 79,
  name: 'web-answer-sources',
  sql: `
CREATE TABLE web_answer_sources (
 answer_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 question_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 url TEXT NOT NULL,
 PRIMARY KEY(answer_id,url),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX web_answer_sources_question ON web_answer_sources(question_id);
CREATE TABLE web_photo_publications (
 job_id INTEGER PRIMARY KEY REFERENCES queue_jobs(id) ON DELETE CASCADE,
 send_id INTEGER NOT NULL, attachments TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(attachments)),
 attempted_at INTEGER, receipt TEXT
) STRICT;
CREATE TRIGGER web_source_hide AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM web_answer_sources WHERE answer_id=NEW.message_id OR question_id=NEW.message_id OR
  answer_id IN (SELECT answer_id FROM personal_answer_sources WHERE source_id=NEW.message_id);
END;
CREATE TRIGGER web_source_confirm_hide AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM web_answer_sources WHERE answer_id=NEW.message_id OR question_id=NEW.message_id OR
  answer_id IN (SELECT answer_id FROM personal_answer_sources WHERE source_id=NEW.message_id);
END;
CREATE TRIGGER web_source_platform_delete AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM web_answer_sources WHERE answer_id=NEW.message_id OR question_id=NEW.message_id OR
  answer_id IN (SELECT answer_id FROM personal_answer_sources WHERE source_id=NEW.message_id);
END;
CREATE TRIGGER web_source_platform_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM web_answer_sources WHERE answer_id=NEW.message_id OR question_id=NEW.message_id OR
  answer_id IN (SELECT answer_id FROM personal_answer_sources WHERE source_id=NEW.message_id);
END;
CREATE TRIGGER web_source_dependency_delete BEFORE DELETE ON personal_answer_sources BEGIN
 DELETE FROM web_answer_sources WHERE answer_id=OLD.answer_id;
END;
`,
} as const;
