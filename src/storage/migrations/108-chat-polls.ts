export const chatPolls = {
  version: 108, name: 'chat-polls',
  sql: `
CREATE TABLE chat_polls (
  question_id INTEGER PRIMARY KEY,chat_id TEXT NOT NULL,generation INTEGER NOT NULL,
  control_revision INTEGER NOT NULL,
  title TEXT NOT NULL, options TEXT NOT NULL CHECK(json_array_length(options) BETWEEN 2 AND 9),
  buttons INTEGER NOT NULL CHECK(buttons IN (0,1)),
  deadline INTEGER, pending_deadline INTEGER, consent_until INTEGER, prompt_id INTEGER UNIQUE, consent_id INTEGER UNIQUE,
  answer_id INTEGER UNIQUE, result_id INTEGER UNIQUE,
  state TEXT NOT NULL CHECK(state IN ('consent','opening','open','closed','cancelled')),
  revision INTEGER NOT NULL DEFAULT 1, displayed INTEGER NOT NULL DEFAULT 0, remote_version INTEGER NOT NULL DEFAULT 0,
  pending TEXT CHECK(pending IS NULL OR json_valid(pending)), attempt_revision INTEGER, next_check INTEGER,
  failed_revision INTEGER, backup INTEGER NOT NULL DEFAULT 0 CHECK(backup IN (0,1)),
  FOREIGN KEY(question_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(prompt_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(consent_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(answer_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(result_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX chat_poll_state ON chat_polls(chat_id,generation,state,deadline);
CREATE TABLE chat_poll_votes (
  poll INTEGER NOT NULL REFERENCES chat_polls(question_id) ON DELETE CASCADE,
  voter TEXT NOT NULL, option INTEGER NOT NULL CHECK(option BETWEEN 1 AND 9),
  sequence INTEGER NOT NULL, input_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  PRIMARY KEY(poll,voter)
) STRICT;
CREATE TABLE chat_poll_events (
  poll INTEGER NOT NULL REFERENCES chat_polls(question_id) ON DELETE CASCADE,
  event TEXT NOT NULL, PRIMARY KEY(poll,event)
) STRICT;
CREATE TRIGGER poll_hide AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
  DELETE FROM chat_polls WHERE NEW.message_id IN (question_id,prompt_id,consent_id,answer_id,result_id);
  DELETE FROM chat_poll_votes WHERE input_id=NEW.message_id;
END;
CREATE TRIGGER poll_confirm_hide AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
  DELETE FROM chat_polls WHERE NEW.message_id IN (question_id,prompt_id,consent_id,answer_id,result_id);
  DELETE FROM chat_poll_votes WHERE input_id=NEW.message_id;
END;
CREATE TRIGGER poll_remove AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
  DELETE FROM chat_polls WHERE NEW.message_id IN (question_id,prompt_id,consent_id,answer_id,result_id);
  DELETE FROM chat_poll_votes WHERE input_id=NEW.message_id;
END;
CREATE TRIGGER poll_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
  DELETE FROM chat_polls WHERE NEW.message_id IN (question_id,prompt_id,consent_id,answer_id,result_id);
  DELETE FROM chat_poll_votes WHERE input_id=NEW.message_id;
END;
CREATE TRIGGER poll_forget_voter AFTER UPDATE OF confirmed_at ON personal_deletions WHEN NEW.confirmed_at IS NOT NULL BEGIN
  DELETE FROM chat_poll_votes WHERE voter=NEW.user_id AND poll IN
    (SELECT question_id FROM chat_polls WHERE chat_id=NEW.chat_id AND generation=NEW.generation);
END;
CREATE TRIGGER poll_vote_remove AFTER DELETE ON chat_poll_votes BEGIN
  UPDATE chat_polls SET revision=revision+1 WHERE state='open' AND question_id=OLD.poll;
END;
`,
} as const;
