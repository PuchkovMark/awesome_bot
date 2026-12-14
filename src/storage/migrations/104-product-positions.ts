export const productPositions = {
  version: 104, name: 'product-positions',
  sql: `
CREATE TABLE web_product_lists (
  answer_id INTEGER PRIMARY KEY,
  question_id INTEGER NOT NULL UNIQUE,
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  previous_answer INTEGER REFERENCES web_product_lists(answer_id) ON DELETE CASCADE,
  selection TEXT NOT NULL CHECK(json_valid(selection) AND json_array_length(selection,'$.items') BETWEEN 1 AND 3),
  FOREIGN KEY(answer_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(question_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX web_product_lists_chat ON web_product_lists(chat_id,generation,answer_id);
CREATE INDEX web_product_continuation ON web_product_lists(previous_answer);
-- Отзыв любой части ответа или его источника отзывает всю нумерацию.
CREATE TRIGGER web_product_source_delete AFTER DELETE ON web_answer_sources BEGIN
  DELETE FROM web_product_lists WHERE question_id=OLD.question_id;
END;
`,
} as const;
