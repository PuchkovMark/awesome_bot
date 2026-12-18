export function privateContextViews(temporary: boolean) {
  return `CREATE ${temporary ? 'TEMP ' : ''}VIEW context_visible_messages AS SELECT m.* FROM personal_visible_messages m
WHERE NOT EXISTS(SELECT 1 FROM private_context_heads h WHERE h.chat_id=m.chat_id)
 OR EXISTS(SELECT 1 FROM private_context_messages p JOIN private_context_heads h USING(chat_id,generation)
    WHERE p.message_id=m.id AND p.chat_id=m.chat_id AND p.number=${temporary ? 'coalesce(private_context_number(m.chat_id),h.active)' : 'h.active'});
CREATE ${temporary ? 'TEMP ' : ''}VIEW context_recap_messages AS SELECT r.* FROM recap_visible_messages r
WHERE NOT EXISTS(SELECT 1 FROM private_context_heads h WHERE h.chat_id=r.chat_id)
 OR EXISTS(SELECT 1 FROM context_visible_messages m WHERE m.id=r.id AND m.chat_id=r.chat_id);
`;
}

export const privateContexts = {
  version: 114,
  name: 'private-contexts',
  sql: `
CREATE TABLE private_context_heads (
  chat_id TEXT PRIMARY KEY, generation INTEGER NOT NULL,
  active INTEGER NOT NULL CHECK(active>0), highest INTEGER NOT NULL CHECK(highest>=active),
  revision INTEGER NOT NULL DEFAULT 1,
  UNIQUE(chat_id,generation),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE TABLE private_contexts (
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, number INTEGER NOT NULL CHECK(number>0),
  title TEXT NOT NULL, created_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(chat_id,generation,number),
  FOREIGN KEY(chat_id,generation) REFERENCES private_context_heads(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE TABLE private_context_messages (
  message_id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL, generation INTEGER NOT NULL, number INTEGER NOT NULL,
  FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation,number) REFERENCES private_contexts(chat_id,generation,number) ON DELETE CASCADE
) STRICT;
CREATE INDEX private_context_journal ON private_context_messages(chat_id,generation,number,message_id);
CREATE TABLE private_context_reminders (
  reminder_id INTEGER PRIMARY KEY REFERENCES personal_reminders(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, number INTEGER NOT NULL,
  FOREIGN KEY(chat_id,generation,number) REFERENCES private_contexts(chat_id,generation,number) ON DELETE CASCADE
) STRICT;
CREATE INDEX private_context_schedules ON private_context_reminders(chat_id,generation,number);
CREATE TABLE private_context_confirmations (
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, number INTEGER NOT NULL,
  author TEXT NOT NULL, code TEXT NOT NULL, fingerprint TEXT NOT NULL, expires_at INTEGER NOT NULL,
  PRIMARY KEY(chat_id,generation,number), UNIQUE(chat_id,generation,code),
  FOREIGN KEY(chat_id,generation,number) REFERENCES private_contexts(chat_id,generation,number) ON DELETE CASCADE
) STRICT;
CREATE TABLE private_context_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  number INTEGER NOT NULL, through_id INTEGER NOT NULL, text TEXT NOT NULL,
  UNIQUE(chat_id,generation,number),
  FOREIGN KEY(chat_id,generation,number) REFERENCES private_contexts(chat_id,generation,number) ON DELETE CASCADE
) STRICT;
CREATE TABLE private_note_sources (
  note_id INTEGER NOT NULL REFERENCES private_context_notes(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  PRIMARY KEY(message_id,note_id)
) STRICT;
CREATE INDEX private_note_dependencies ON private_note_sources(note_id,message_id);
-- Допуск для одного вопроса хранит только проверяемые номера, без копии текста.
CREATE TABLE private_context_reads (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  sources TEXT NOT NULL CHECK(json_valid(sources))
) STRICT;
-- У прежней лички один исходный разговор. Не переносим недопущенную историю и чужие сообщения.
INSERT INTO private_context_heads(chat_id,generation,active,highest)
SELECT c.chat_id,c.generation,1,1 FROM chat_connections c JOIN chats s USING(chat_id)
WHERE c.established=1 AND (EXISTS(SELECT 1 FROM messages m WHERE m.chat_id=c.chat_id AND m.role='user' AND m.user_id=c.chat_id)
  OR (c.chat_id='vk:'||CAST(substr(c.chat_id,4) AS INTEGER) AND CAST(substr(c.chat_id,4) AS INTEGER) BETWEEN 1 AND 1999999999))
AND NOT EXISTS(SELECT 1 FROM chat_author_labels a WHERE a.chat_id=c.chat_id AND a.generation=c.generation);
INSERT INTO private_contexts(chat_id,generation,number,title,created_at)
SELECT h.chat_id,h.generation,1,'Разговор №1',s.created_at FROM private_context_heads h JOIN chats s USING(chat_id);
INSERT INTO private_context_messages
SELECT m.id,h.chat_id,h.generation,1 FROM private_context_heads h JOIN personal_visible_messages m USING(chat_id)
LEFT JOIN history_retention_boundaries b ON b.chat_id=h.chat_id AND b.generation=h.generation
WHERE (m.role='assistant' OR m.user_id=h.chat_id) AND m.id>coalesce(b.cleared_through,0)
 AND m.timestamp>coalesce(b.expired_through,-1);
INSERT INTO private_context_reminders
SELECT r.id,r.chat_id,r.generation,p.number FROM verified_reminders r
JOIN personal_reminder_inputs i ON i.reminder_id=r.id AND i.repeated_request=0
 AND i.source_chat_id=r.chat_id AND i.source_generation=r.generation
 AND i.target_chat_id=r.chat_id AND i.target_generation=r.generation
JOIN messages m ON m.chat_id=r.chat_id AND m.platform_message_id=i.event_id AND m.role='user'
JOIN private_context_messages p ON p.message_id=m.id AND p.generation=r.generation
WHERE i.rowid=(SELECT min(x.rowid) FROM personal_reminder_inputs x WHERE x.reminder_id=r.id AND x.repeated_request=0);
-- Фоновая очистка и выгрузка работают с полным журналом. Чтение для модели всегда ограничено
-- назначением задания либо активной темой при отсутствии задания.
${privateContextViews(false)}
-- При каскадном удалении источника очищаем только связанную сводку.
CREATE TRIGGER private_note_expired AFTER DELETE ON private_note_sources BEGIN
 DELETE FROM private_context_notes WHERE id=OLD.note_id;
END;
CREATE TRIGGER private_note_changed AFTER UPDATE OF text,user_id,role,purpose,timestamp ON messages
WHEN NEW.text<>OLD.text OR NEW.user_id<>OLD.user_id OR NEW.role<>OLD.role OR NEW.purpose<>OLD.purpose OR NEW.timestamp<>OLD.timestamp BEGIN
 DELETE FROM private_context_notes WHERE id IN (SELECT note_id FROM private_note_sources WHERE message_id=OLD.id);
 UPDATE private_contexts SET revision=revision+1 WHERE (chat_id,generation,number) IN
 (SELECT chat_id,generation,number FROM private_context_messages WHERE message_id=OLD.id)
 AND (NEW.text<>OLD.text OR NEW.user_id<>OLD.user_id OR NEW.role<>OLD.role OR NEW.timestamp<>OLD.timestamp);
END;
CREATE TRIGGER private_note_hidden AFTER INSERT ON personal_hidden_messages BEGIN
 DELETE FROM private_context_notes WHERE id IN (SELECT note_id FROM private_note_sources WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER private_note_revoked AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
 DELETE FROM private_context_notes WHERE id IN (SELECT note_id FROM private_note_sources WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER private_note_revoked_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
 DELETE FROM private_context_notes WHERE id IN (SELECT note_id FROM private_note_sources WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER private_confirmation_disabled AFTER UPDATE OF enabled ON chats WHEN NEW.enabled=0 BEGIN
 DELETE FROM private_context_confirmations WHERE chat_id=NEW.chat_id;
END;
CREATE TRIGGER private_reminder_changed AFTER UPDATE OF state,text,due_at,draft ON personal_reminders
WHEN OLD.state<>NEW.state OR OLD.text IS NOT NEW.text OR OLD.due_at IS NOT NEW.due_at OR OLD.draft IS NOT NEW.draft BEGIN
 UPDATE private_contexts SET revision=revision+1 WHERE (chat_id,generation,number) IN
 (SELECT chat_id,generation,number FROM private_context_reminders WHERE reminder_id=NEW.id);
END;
`,
} as const;
