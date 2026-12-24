export const memoryRetiredSources = {
  version: 150, name: 'memory-retired-sources',
  sql: `
-- Отменённое обещание без отдельной старой версии в памяти. Такое бывает после
-- восстановления раннего снимка или при обработке обещания и отказа в одной порции.
CREATE TABLE memory_retired_sources (
 message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX memory_superseded ON memory_facts(latest) WHERE current=0;
CREATE TRIGGER memory_retired_edit AFTER UPDATE OF text,user_id,author_name,role,reply_to_message_id,timestamp,purpose ON messages
 WHEN OLD.text IS NOT NEW.text OR OLD.user_id IS NOT NEW.user_id OR OLD.author_name IS NOT NEW.author_name
 OR OLD.role IS NOT NEW.role OR OLD.reply_to_message_id IS NOT NEW.reply_to_message_id OR OLD.timestamp IS NOT NEW.timestamp
 OR OLD.purpose IS NOT NEW.purpose BEGIN
 DELETE FROM memory_retired_sources WHERE message_id=NEW.id;
END;
CREATE TRIGGER memory_retired_detach AFTER DELETE ON private_context_messages BEGIN
 DELETE FROM memory_retired_sources WHERE message_id=OLD.message_id;
END;
CREATE TRIGGER memory_retired_hide AFTER INSERT ON personal_hidden_messages BEGIN
 DELETE FROM memory_retired_sources WHERE message_id=NEW.message_id;
END;
`,
} as const;
