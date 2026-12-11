const now = "CAST(round(unixepoch('subsec')*1000) AS INTEGER)";
const updateObservation = `
  INSERT OR IGNORE INTO participant_activity_gaps(chat_id,generation,kind,started_at)
  SELECT c.chat_id,c.generation,'journal',${now} FROM chat_connections c JOIN participant_activity_collection a USING(chat_id,generation) LEFT JOIN chats s USING(chat_id)
  WHERE c.chat_id=new.chat_id AND (c.state<>'active' OR coalesce(s.enabled,1)=0);
  UPDATE participant_activity_gaps SET ended_at=max(started_at,${now})
  WHERE chat_id=new.chat_id AND kind='journal' AND ended_at IS NULL AND EXISTS (
    SELECT 1 FROM chat_connections c LEFT JOIN chats s USING(chat_id)
    WHERE c.chat_id=new.chat_id AND c.state='active' AND coalesce(s.enabled,1)=1);
`;
export const participantActivity = {
  version: 93, name: 'participant-activity',
  sql: `
CREATE TABLE participant_activity_collection (
  chat_id TEXT NOT NULL,generation INTEGER NOT NULL,started_at INTEGER NOT NULL,baseline_at INTEGER,journal_cleared_at INTEGER,
  PRIMARY KEY(chat_id,generation),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_metrics_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE TABLE participant_activity_gaps (
  chat_id TEXT NOT NULL,generation INTEGER NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('journal','roster','offline')),
  started_at INTEGER NOT NULL,ended_at INTEGER,
  FOREIGN KEY(chat_id,generation) REFERENCES participant_activity_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE UNIQUE INDEX participant_activity_open_gap ON participant_activity_gaps(chat_id,generation,kind) WHERE ended_at IS NULL;
CREATE INDEX participant_activity_gap_window ON participant_activity_gaps(chat_id,generation,started_at);
CREATE TABLE participant_movements (
  chat_id TEXT NOT NULL,generation INTEGER NOT NULL,user_id TEXT NOT NULL,
  change TEXT NOT NULL CHECK(change IN ('joined','left','removed','absent')),
  earliest INTEGER NOT NULL,latest INTEGER NOT NULL,exact INTEGER NOT NULL CHECK(exact IN (0,1)),
  CHECK(earliest<=latest),
  FOREIGN KEY(chat_id,generation) REFERENCES participant_activity_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX participant_movement_window ON participant_movements(chat_id,generation,latest);
CREATE INDEX participant_movement_subject ON participant_movements(chat_id,generation,user_id,latest);
CREATE TABLE participant_requests (
  chat_id TEXT NOT NULL,generation INTEGER NOT NULL,message_id INTEGER NOT NULL,user_id TEXT NOT NULL,at INTEGER NOT NULL,
  PRIMARY KEY(chat_id,generation,message_id),
  FOREIGN KEY(chat_id,generation) REFERENCES participant_activity_collection(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX participant_request_window ON participant_requests(chat_id,generation,user_id,at);
ALTER TABLE chat_metrics_attempts ADD COLUMN participant_id TEXT;
ALTER TABLE chat_generator_tokens ADD COLUMN participant_id TEXT;
CREATE INDEX participant_model_tokens ON chat_metrics_attempts(chat_id,generation,participant_id,admitted_at) WHERE participant_id IS NOT NULL;
CREATE INDEX participant_generator_tokens ON chat_generator_tokens(chat_id,generation,participant_id,at) WHERE participant_id IS NOT NULL;
INSERT INTO participant_activity_collection SELECT chat_id,generation,${now},NULL,NULL FROM chat_metrics_collection;
INSERT INTO participant_activity_gaps SELECT c.chat_id,c.generation,'journal',a.started_at,NULL
  FROM chat_connections c JOIN participant_activity_collection a USING(chat_id,generation) LEFT JOIN chats s USING(chat_id)
  WHERE c.state<>'active' OR coalesce(s.enabled,1)=0;
CREATE TRIGGER participant_activity_start AFTER INSERT ON chat_metrics_collection BEGIN
  INSERT INTO participant_activity_collection VALUES(new.chat_id,new.generation,new.started_at,NULL,NULL);
  ${updateObservation}
END;
CREATE TRIGGER participant_activity_connection AFTER UPDATE OF state ON chat_connections WHEN new.state<>old.state BEGIN
  ${updateObservation}
END;
CREATE TRIGGER participant_activity_enabled AFTER UPDATE OF enabled ON chats WHEN new.enabled<>old.enabled BEGIN
  ${updateObservation}
END;
CREATE TRIGGER participant_activity_chat_created AFTER INSERT ON chats WHEN new.enabled=0 BEGIN
  ${updateObservation}
END;
CREATE TABLE participant_observer_clock (singleton INTEGER PRIMARY KEY CHECK(singleton=1),last_tick INTEGER NOT NULL);
CREATE TRIGGER participant_observer_tick AFTER UPDATE OF expires_at ON queue_lease WHEN new.token IS NOT NULL BEGIN
  INSERT INTO participant_observer_clock VALUES(1,${now}) ON CONFLICT(singleton) DO UPDATE SET last_tick=excluded.last_tick;
END;
`,
} as const;
