const revoke = `
  -- До физического удаления исходной реплики остаётся отметка, исключающая повторный заказ.
  UPDATE search_research_requests SET provider_id=NULL,answer_id=NULL
    WHERE question_id=NEW.message_id OR answer_id=NEW.message_id OR answer_id IN
      (SELECT answer_id FROM personal_answer_sources WHERE source_id=NEW.message_id);
`;

export const searchResearch = {
  version: 105, name: 'search-research',
  sql: `
-- Счёт не зависит от срока жизни реплики. При удалении чата остаётся только расход бота.
CREATE TABLE search_research_charges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  generation INTEGER REFERENCES chat_connections(generation) ON DELETE SET NULL,
  attempted_at INTEGER NOT NULL,
  reserved INTEGER NOT NULL CHECK(reserved>0),
  settled_at INTEGER, spent INTEGER CHECK(spent>=0),
  CHECK((spent IS NULL)=(settled_at IS NULL))
) STRICT;
CREATE INDEX search_research_quota ON search_research_charges(settled_at,generation);
-- Расхождение с архивом приостанавливает только Research до сверки с поставщиком.
CREATE TABLE search_research_unverified (
  id INTEGER NOT NULL, attempted_at INTEGER NOT NULL,
  reserved INTEGER NOT NULL, settled_at INTEGER, spent INTEGER,
  PRIMARY KEY(id,attempted_at,reserved)
) STRICT;
CREATE TABLE search_research_requests (
  question_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  charge_id INTEGER NOT NULL UNIQUE REFERENCES search_research_charges(id),
  provider_id TEXT UNIQUE,
  answer_id INTEGER UNIQUE REFERENCES messages(id) ON DELETE SET NULL,
  FOREIGN KEY(question_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER research_answer_remove AFTER UPDATE OF answer_id ON search_research_requests
  WHEN OLD.answer_id IS NOT NULL AND NEW.answer_id IS NULL AND NEW.provider_id IS NOT NULL BEGIN
    UPDATE search_research_requests SET provider_id=NULL WHERE question_id=NEW.question_id;
END;
CREATE TRIGGER research_hide AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN ${revoke} END;
CREATE TRIGGER research_confirm_hide AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN ${revoke} END;
CREATE TRIGGER research_platform_delete AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN ${revoke} END;
CREATE TRIGGER research_platform_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN ${revoke} END;
CREATE TRIGGER research_dependency_delete BEFORE DELETE ON personal_answer_sources BEGIN
  UPDATE search_research_requests SET provider_id=NULL,answer_id=NULL WHERE answer_id=OLD.answer_id;
END;
`,
} as const;
