const invalidate = `
 DELETE FROM shown_selections WHERE answer_id=NEW.message_id OR question_id=NEW.message_id
 OR answer_id IN (SELECT answer_id FROM personal_answer_sources WHERE source_id=NEW.message_id)
 OR EXISTS(SELECT 1 FROM json_each(shown_selections.items) WHERE json_extract(value,'$.sourceId')=NEW.message_id);
`;
export const shownSelections = {
 version: 106, name: 'shown-selections',
 sql: `
CREATE TABLE shown_selections(
 answer_id INTEGER PRIMARY KEY, question_id INTEGER NOT NULL,
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 items TEXT NOT NULL CHECK(json_valid(items) AND json_array_length(items) BETWEEN 1 AND 20),
 FOREIGN KEY(answer_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
 FOREIGN KEY(question_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX shown_selections_scope ON shown_selections(chat_id,generation,question_id);
CREATE TRIGGER shown_hide AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN ${invalidate} END;
CREATE TRIGGER shown_confirm AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN ${invalidate} END;
CREATE TRIGGER shown_deleted AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN ${invalidate} END;
CREATE TRIGGER shown_changed AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN ${invalidate} END;
CREATE TRIGGER shown_dependent BEFORE DELETE ON personal_answer_sources BEGIN
 DELETE FROM shown_selections WHERE answer_id=OLD.answer_id;
END;
`,
} as const;
