export const memberEvents = {
 version:140, name:'member-events',
 sql:`
CREATE TABLE member_events(
 chat_id TEXT NOT NULL,generation INTEGER NOT NULL,user_id TEXT NOT NULL,
 at INTEGER NOT NULL,origin TEXT NOT NULL,operation TEXT NOT NULL,outcome TEXT NOT NULL,amount INTEGER NOT NULL,
 PRIMARY KEY(chat_id,generation,user_id,origin,operation),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX member_events_user ON member_events(chat_id,generation,user_id,at);
CREATE INDEX member_events_expiry ON member_events(at);
CREATE TABLE member_events_start(singleton INTEGER PRIMARY KEY CHECK(singleton=1),at INTEGER NOT NULL) STRICT;
INSERT INTO member_events_start VALUES(1,CAST(unixepoch('subsec')*1000 AS INTEGER));

INSERT OR IGNORE INTO member_events
 SELECT chat_id,generation,user_id,created_at,'work:'||request_id,kind,delivery,1 FROM drawing_archive WHERE user_id<>chat_id;

CREATE TRIGGER member_event_poll AFTER UPDATE OF state ON chat_polls
 WHEN NEW.state='open' AND OLD.state<>'open' BEGIN
 INSERT OR IGNORE INTO member_events
 SELECT NEW.chat_id,NEW.generation,coalesce(c.author_id,m.user_id),m.timestamp,'poll:'||NEW.question_id,'poll','created',1
 FROM messages m LEFT JOIN cabinet_polls c ON c.publication=m.id
 WHERE m.id=NEW.question_id AND m.chat_id=NEW.chat_id AND (c.author_id IS NOT NULL OR (m.sender_bot=0 AND m.role='user'));
END;
CREATE TRIGGER member_event_erased AFTER UPDATE OF confirmed_at ON personal_deletions
 WHEN NEW.confirmed_at IS NOT NULL BEGIN
 DELETE FROM member_events WHERE chat_id=NEW.chat_id AND generation=NEW.generation AND user_id=NEW.user_id;
END;
CREATE TRIGGER member_event_purge AFTER UPDATE OF purged_at ON participant_departures
 WHEN NEW.purged_at IS NOT NULL BEGIN
 DELETE FROM member_events WHERE chat_id=NEW.chat_id AND generation=NEW.generation AND user_id=NEW.user_id AND at<=NEW.purged_at;
END;
` + ['INSERT','UPDATE'].map(event=>`
CREATE TRIGGER member_event_tool_${event} AFTER ${event} ON tool_activity
 WHEN NEW.operation NOT LIKE '%reminder%' AND NEW.operation NOT LIKE '%vote%' BEGIN
 INSERT INTO member_events
 SELECT r.chat_id,r.generation,r.user_id,NEW.at,'tool:'||NEW.job_id||':'||NEW.id,
  NEW.actor||'.'||NEW.operation,NEW.outcome,1
 FROM queue_jobs j JOIN participant_requests r USING(chat_id,generation,message_id)
 WHERE j.id=NEW.job_id AND j.initiative_cause IS NULL AND j.group_reply_assessment IS NOT 'initiative'
 ON CONFLICT DO UPDATE SET outcome=excluded.outcome;
END;
CREATE TRIGGER member_event_reminder_${event} AFTER ${event} ON group_reminders
 WHEN NEW.state='pending' AND NEW.personal_reply IS NULL BEGIN
 INSERT OR IGNORE INTO member_events VALUES(NEW.chat_id,NEW.generation,NEW.author_id,NEW.origin_at,'reminder:'||NEW.id,'reminder','created',1);
END;
`).join('')+['questionnaire_progress','profile_facts','questionnaire_pictures','member_events','drawing_archive','personal_profile_choices','disclosure_publications','participant_departures'].flatMap(table=>['insert','update','delete'].map(event=>`
 CREATE TRIGGER member_event_live_${table}_${event} AFTER ${event} ON ${table} BEGIN
 UPDATE cabinet_live_versions SET roster=roster+1 WHERE chat_id=${event==='delete'?'OLD':'NEW'}.chat_id;
 END;
`)).join('')
} as const;
