export const chatIntroductions = {
  version: 146,
  name: 'chat-introductions',
  sql: `
CREATE TABLE chat_introductions (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('introduction','owner')),
 state TEXT NOT NULL CHECK(state IN ('existing','pending','sending','unknown','delivered','cancelled')),
 reason TEXT CHECK(reason IN ('rights','owner_closed','unavailable','unconfirmed')),
 text TEXT, send_id INTEGER UNIQUE, attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt>=0),
 replayed INTEGER NOT NULL DEFAULT 0 CHECK(replayed IN (0,1)),
 attempted_at INTEGER, receipt TEXT, delivered_at INTEGER, notice_created_at INTEGER,
 UNIQUE(generation,kind),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX introductions_scope ON chat_introductions(chat_id,generation);
CREATE INDEX owner_notices_page ON chat_introductions(notice_created_at DESC,id DESC) WHERE kind='owner';
-- Предупреждения владельцу о правах продолжают действовать независимо от приветствия.
INSERT INTO chat_introductions(id,chat_id,generation,kind,state,reason,text,send_id,attempt,replayed,
 attempted_at,receipt,delivered_at,notice_created_at)
 SELECT id,chat_id,generation,kind,state,nullif(reason,'stale_version'),text,send_id,attempt,replayed,
 attempted_at,receipt,delivered_at,notice_created_at FROM disclosure_publications WHERE kind='owner';
INSERT INTO chat_introductions(chat_id,generation,kind,state)
 SELECT chat_id,generation,'introduction','existing' FROM chat_connections;
CREATE TABLE historical_deliveries (
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, version INTEGER NOT NULL, delivered_at INTEGER NOT NULL,
 PRIMARY KEY(chat_id,generation,version,delivered_at),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
INSERT OR IGNORE INTO historical_deliveries
 SELECT chat_id,generation,version,delivered_at FROM disclosure_publications
 WHERE kind<>'owner' AND state='delivered' AND receipt IS NOT NULL AND delivered_at IS NOT NULL;

-- Только для переноса. Закрепляем прежние ограничения за конкретным материалом.
CREATE TEMP TABLE previous_audience AS
 WITH latest AS (SELECT * FROM disclosure_versions ORDER BY version DESC LIMIT 1),
 delivered AS (SELECT chat_id,generation,max(version) AS version FROM disclosure_publications
 WHERE kind<>'owner' AND state='delivered' AND receipt IS NOT NULL GROUP BY chat_id,generation)
 SELECT p.chat_id,p.generation,
 min(CASE WHEN p.version=d.version AND v.storage_policy=l.storage_policy
   AND instr(l.details_text,'Публичные ответы и выбранную картинку анкеты видят участники беседы, её администраторы Пенька и владелец Пенька, даже если он не входит в беседу. Этой же аудитории доступны доставленные рисунки и правки за 30 суток.')>0 AND instr(v.details_text,'Публичные ответы и выбранную картинку анкеты видят участники беседы, её администраторы Пенька и владелец Пенька, даже если он не входит в беседу. Этой же аудитории доступны доставленные рисунки и правки за 30 суток.')>0
   AND instr(substr(p.text,length(coalesce(p.wording_prefix,''))+1),'Публичные ответы и выбранную картинку анкеты видят участники беседы, её администраторы Пенька и владелец Пенька, даже если он не входит в беседу. Этой же аудитории доступны доставленные рисунки и правки за 30 суток.')>0
   THEN p.delivered_at END) AS member_since,
 min(CASE WHEN instr(v.details_text,'Готовые рисунки и правки хранятся 30 дней. В беседе их могут найти участники этой беседы, в личке доступны только свои. Работы без подтверждения доставки видны только заказчику.')>0 AND instr(p.text,'Готовые рисунки и правки хранятся 30 дней. В беседе их могут найти участники этой беседы, в личке доступны только свои. Работы без подтверждения доставки видны только заказчику.')>0 THEN p.delivered_at END) AS drawing_since
 FROM disclosure_publications p JOIN disclosure_versions v USING(version)
 JOIN delivered d USING(chat_id,generation) CROSS JOIN latest l
 WHERE p.state='delivered' AND p.receipt IS NOT NULL AND p.kind<>'owner' AND v.required_version=l.required_version
 GROUP BY p.chat_id,p.generation;
CREATE UNIQUE INDEX temp.previous_audience_scope ON previous_audience(chat_id,generation);
CREATE TABLE legacy_member_fields(
 fact_id INTEGER PRIMARY KEY REFERENCES profile_facts(id) ON DELETE CASCADE
) STRICT;
INSERT INTO legacy_member_fields
 SELECT f.id FROM profile_facts f LEFT JOIN previous_audience a USING(chat_id,generation)
 WHERE f.source_at IS NULL OR a.member_since IS NULL OR f.source_at<=a.member_since;
CREATE TABLE legacy_member_pictures(
 chat_id TEXT NOT NULL,generation INTEGER NOT NULL,user_id TEXT NOT NULL,revision TEXT NOT NULL,
 PRIMARY KEY(chat_id,generation,user_id),
 FOREIGN KEY(chat_id,generation,user_id) REFERENCES questionnaire_pictures(chat_id,generation,user_id) ON DELETE CASCADE
) STRICT;
INSERT INTO legacy_member_pictures
 SELECT p.chat_id,p.generation,p.user_id,p.revision FROM questionnaire_pictures p
 LEFT JOIN previous_audience a USING(chat_id,generation)
 WHERE p.image IS NOT NULL AND (a.member_since IS NULL OR p.changed_at<=a.member_since);
CREATE TRIGGER forget_picture_audience AFTER UPDATE OF revision ON questionnaire_pictures
 WHEN NEW.revision<>OLD.revision BEGIN
 DELETE FROM legacy_member_pictures WHERE chat_id=OLD.chat_id AND generation=OLD.generation AND user_id=OLD.user_id;
END;
CREATE TABLE legacy_drawing_audience(
 drawing_id INTEGER PRIMARY KEY REFERENCES drawing_archive(id) ON DELETE CASCADE,
 chat_only INTEGER NOT NULL CHECK(chat_only IN(0,1))
) STRICT;
INSERT INTO legacy_drawing_audience
 SELECT d.id,coalesce(d.created_at>a.drawing_since,0) FROM drawing_archive d
 LEFT JOIN previous_audience a USING(chat_id,generation)
 WHERE a.drawing_since IS NULL OR d.created_at<=a.drawing_since OR a.member_since IS NULL OR d.created_at<=a.member_since;
DROP TABLE temp.previous_audience;
ALTER TABLE queue_jobs DROP COLUMN disclosure_version;
ALTER TABLE autonomous_questions DROP COLUMN disclosure_version;
ALTER TABLE group_reply_assessments DROP COLUMN disclosure_version;
ALTER TABLE greeting_windows DROP COLUMN invitation_disclosure;
DROP TABLE reminder_list_disclosures;
DROP TABLE disclosure_publications;
DROP TABLE disclosure_versions;
DROP TRIGGER message_voice_personal_erasure;
DROP TRIGGER message_voice_confirm_erasure;
DROP TRIGGER message_voice_platform_delete;
DROP TRIGGER message_voice_platform_update;
DROP TRIGGER voice_projection_erasure;
DROP TRIGGER voice_pause;
DROP TRIGGER voice_hide;
CREATE TABLE next_voice_recordings (
  message_id INTEGER NOT NULL, chat_id TEXT NOT NULL, generation INTEGER NOT NULL,
  position INTEGER NOT NULL DEFAULT 0 CHECK(position>=0),
  reference TEXT, transcript_state TEXT NOT NULL CHECK(transcript_state IN ('ready','absent','pending','empty','error')),
  transcript_text TEXT, recognition TEXT,
  state TEXT NOT NULL DEFAULT 'legacy' CHECK(state IN ('legacy','pending','confirmed','failed','cancelled')),
  caption TEXT, received_at INTEGER,
  decided INTEGER NOT NULL DEFAULT 1 CHECK(decided IN (0,1)),
  duration_ms INTEGER CHECK(duration_ms>0), cpu_ms INTEGER NOT NULL DEFAULT 0 CHECK(cpu_ms>=0),
  previous_request INTEGER NOT NULL DEFAULT 0 CHECK(previous_request IN (0,1)),
  PRIMARY KEY(message_id,position),
  CHECK((transcript_state='ready')=(transcript_text IS NOT NULL)),
  CHECK(state='legacy' OR (caption IS NOT NULL AND received_at IS NOT NULL)),
  CHECK(state='legacy' OR (state='confirmed')=(transcript_text IS NOT NULL OR recognition IS NOT NULL)),
  CHECK(state='legacy' OR transcript_text IS NULL OR recognition IS NULL),
  FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
INSERT INTO next_voice_recordings
 SELECT message_id,chat_id,generation,position,reference,transcript_state,transcript_text,recognition,state,caption,received_at,
 decided,duration_ms,cpu_ms,previous_request FROM message_voice_recordings;
DROP TABLE message_voice_recordings;
ALTER TABLE next_voice_recordings RENAME TO message_voice_recordings;
CREATE INDEX message_voice_connection ON message_voice_recordings(chat_id,generation);
CREATE INDEX message_voice_pending ON message_voice_recordings(chat_id,generation,message_id) WHERE state='pending';
CREATE TRIGGER message_voice_personal_erasure AFTER INSERT ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM message_voice_recordings WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_voice_confirm_erasure AFTER UPDATE OF disputed ON personal_hidden_messages WHEN NEW.disputed=0 BEGIN
 DELETE FROM message_voice_recordings WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_voice_platform_delete AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM message_voice_recordings WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER message_voice_platform_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM message_voice_recordings WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER voice_projection_erasure AFTER DELETE ON message_voice_recordings
WHEN OLD.state='confirmed' AND OLD.caption IS NOT NULL AND EXISTS(SELECT 1 FROM messages WHERE id=OLD.message_id) BEGIN
 UPDATE messages SET text=OLD.caption WHERE id=OLD.message_id AND chat_id=OLD.chat_id AND text<>OLD.caption;
 DELETE FROM semantic_history_items WHERE message_id=OLD.message_id;
 DELETE FROM chat_summaries WHERE id IN (SELECT summary_id FROM chat_summary_sources WHERE message_id=OLD.message_id);
END;
CREATE TRIGGER voice_pause AFTER UPDATE OF enabled ON chats WHEN NEW.enabled=0 BEGIN
 UPDATE message_voice_recordings SET state='cancelled',decided=1
 WHERE chat_id=NEW.chat_id AND state IN ('pending','failed');
END;
CREATE TRIGGER voice_hide AFTER INSERT ON personal_hidden_messages BEGIN
 UPDATE message_voice_recordings SET state='cancelled',decided=1
 WHERE message_id=NEW.message_id AND state IN ('pending','failed');
END;
`,
} as const;
