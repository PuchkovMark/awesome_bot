export const memoryReflections = {
  version: 149, name: 'memory-reflections',
  sql: `
-- Позиция 0 отмечает последнюю отправленную на свёртку порцию.
-- Остальные позиции хранят только ссылки на проверяемые версии.
CREATE TABLE memory_reflections (
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, conversation INTEGER NOT NULL CHECK(conversation>=0),
 position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 8),
 through_id INTEGER, fact INTEGER REFERENCES memory_facts(id) ON DELETE CASCADE,
 CHECK((position=0 AND through_id IS NOT NULL AND fact IS NULL)
    OR (position>0 AND through_id IS NULL AND fact IS NOT NULL)),
 PRIMARY KEY(chat_id,generation,conversation,position),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE UNIQUE INDEX memory_reflection_fact ON memory_reflections(fact) WHERE fact IS NOT NULL;
CREATE INDEX memory_for_reflection ON memory_facts(chat_id,generation,conversation,id) WHERE current=1;
CREATE TRIGGER memory_reflection_close AFTER DELETE ON private_contexts BEGIN
 DELETE FROM memory_reflections WHERE chat_id=OLD.chat_id AND generation=OLD.generation AND conversation=OLD.number;
END;
CREATE TRIGGER memory_reflection_superseded AFTER UPDATE OF current ON memory_facts WHEN NEW.current=0 BEGIN
 DELETE FROM memory_reflections WHERE fact=NEW.id;
END;
`,
} as const;
