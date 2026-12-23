export const drawingArchive = {
  version: 132,
  name: 'drawing-archive',
  sql: `
CREATE TABLE drawing_archive_gaps (
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(chat_id,generation,created_at),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE TABLE drawing_archive (
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  request_id INTEGER NOT NULL, material_id INTEGER NOT NULL, user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at=created_at+2592000000),
  kind TEXT NOT NULL CHECK(kind IN ('drawing','edit')),
  delivery TEXT NOT NULL CHECK(delivery IN ('unknown','failed','delivered')),
  media_type TEXT NOT NULL CHECK(media_type IN ('image/jpeg','image/png')),
  photo BLOB NOT NULL CHECK(length(photo) BETWEEN 1 AND 2097152),
  UNIQUE(chat_id,generation,request_id), UNIQUE(id,chat_id,generation),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE,
  FOREIGN KEY(request_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(material_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX drawing_archive_time ON drawing_archive(chat_id,generation,created_at,id);
CREATE INDEX drawing_archive_expiry ON drawing_archive(expires_at);
CREATE INDEX drawing_archive_source ON drawing_archive(material_id);
CREATE INDEX drawing_archive_request ON drawing_archive(request_id);
CREATE TABLE drawing_publications (
  drawing_id INTEGER NOT NULL, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  answer_id INTEGER NOT NULL, original INTEGER NOT NULL CHECK(original IN (0,1)),
  position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 3),
  PRIMARY KEY(answer_id,drawing_id), UNIQUE(answer_id,position),
  FOREIGN KEY(drawing_id,chat_id,generation) REFERENCES drawing_archive(id,chat_id,generation) ON DELETE CASCADE,
  FOREIGN KEY(answer_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX drawing_publications_work ON drawing_publications(drawing_id);
CREATE TRIGGER drawing_answer_removed AFTER DELETE ON drawing_publications WHEN OLD.original=1 BEGIN
 DELETE FROM drawing_archive WHERE id=OLD.drawing_id;
END;
CREATE TRIGGER drawing_author_removed AFTER UPDATE OF confirmed_at ON personal_deletions
 WHEN NEW.confirmed_at IS NOT NULL BEGIN
 DELETE FROM drawing_archive WHERE chat_id=NEW.chat_id AND generation=NEW.generation AND user_id=NEW.user_id;
END;
CREATE TRIGGER drawing_author_purged AFTER UPDATE OF purged_at ON participant_departures
 WHEN NEW.purged_at IS NOT NULL BEGIN
 DELETE FROM drawing_archive WHERE chat_id=NEW.chat_id AND generation=NEW.generation AND user_id=NEW.user_id AND created_at<=NEW.purged_at;
END;
` + [
  ['hidden','INSERT ON personal_hidden_messages','NEW.disputed=0'],
  ['hidden_update','UPDATE OF disputed ON personal_hidden_messages','NEW.disputed=0'],
  ['removed','INSERT ON recap_recovery_sources',"NEW.outcome IN ('deleted','mismatch')"],
  ['removed_update','UPDATE OF outcome ON recap_recovery_sources',"NEW.outcome IN ('deleted','mismatch')"],
].map(([name,action,condition])=>`
CREATE TRIGGER drawing_${name} AFTER ${action} WHEN ${condition} BEGIN
 DELETE FROM drawing_archive WHERE request_id=NEW.message_id OR material_id=NEW.message_id;
 DELETE FROM drawing_publications WHERE answer_id=NEW.message_id;
END;`).join('\n'),
} as const;
