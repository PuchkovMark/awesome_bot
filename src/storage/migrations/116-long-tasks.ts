export const longTasks = {
  version: 116, name: 'long-tasks',
  sql: `
CREATE TABLE long_tasks(
 job_id INTEGER PRIMARY KEY REFERENCES queue_jobs(id) ON DELETE CASCADE,
 chat_id TEXT NOT NULL, generation INTEGER NOT NULL, author TEXT NOT NULL, context_number INTEGER,
 revision INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL DEFAULT 'active'
   CHECK(state IN ('active','quota','input','ready','unknown','blocked')),
 plan TEXT NOT NULL CHECK(json_valid(plan)), completed INTEGER NOT NULL DEFAULT 0,
 question TEXT, clarification_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
 plan_message TEXT, plan_version INTEGER NOT NULL DEFAULT 0, shown_revision INTEGER NOT NULL DEFAULT 0,
 static INTEGER NOT NULL DEFAULT 0, pending_revision INTEGER, operation_key TEXT,
 turns INTEGER NOT NULL DEFAULT 0, steps INTEGER NOT NULL, attempts INTEGER NOT NULL,
 pending_calls INTEGER NOT NULL DEFAULT 0, allowed_steps INTEGER NOT NULL CHECK(allowed_steps BETWEEN 1 AND 16),
 branch_mask INTEGER NOT NULL DEFAULT 0 CHECK(branch_mask BETWEEN 0 AND 3),
 helper_bonus INTEGER NOT NULL DEFAULT 0 CHECK(helper_bonus IN (0,5)),
 retry INTEGER NOT NULL DEFAULT 0, turn_after INTEGER NOT NULL DEFAULT 0,
 paused_at INTEGER, wake_at INTEGER NOT NULL DEFAULT 0, needed INTEGER NOT NULL DEFAULT 1, expires_at INTEGER NOT NULL,
 UNIQUE(chat_id,generation,plan_message),
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE,
 FOREIGN KEY(chat_id,generation,context_number) REFERENCES private_contexts(chat_id,generation,number) ON DELETE CASCADE
) STRICT;
CREATE INDEX long_task_deadlines ON long_tasks(expires_at);
CREATE INDEX long_task_clarification ON long_tasks(clarification_id) WHERE clarification_id IS NOT NULL;
CREATE TABLE long_task_sections(
 job_id INTEGER NOT NULL REFERENCES long_tasks(job_id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL, body TEXT NOT NULL, revision INTEGER NOT NULL,
 PRIMARY KEY(job_id,ordinal)
) STRICT;
CREATE TABLE long_task_sources(
 job_id INTEGER NOT NULL REFERENCES long_tasks(job_id) ON DELETE CASCADE,
 message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 PRIMARY KEY(job_id,message_id)
) STRICT;
CREATE INDEX long_task_message ON long_task_sources(message_id);
CREATE TRIGGER long_boundary_added AFTER INSERT ON history_retention_boundaries BEGIN
 DELETE FROM long_tasks WHERE chat_id=NEW.chat_id AND generation=NEW.generation AND EXISTS(
 SELECT 1 FROM long_task_sources s JOIN messages m ON m.id=s.message_id WHERE s.job_id=long_tasks.job_id
 AND (m.id<=NEW.cleared_through OR m.timestamp<=NEW.expired_through));
END;
CREATE TRIGGER long_boundary_updated AFTER UPDATE OF cleared_through,expired_through ON history_retention_boundaries BEGIN
 DELETE FROM long_tasks WHERE chat_id=NEW.chat_id AND generation=NEW.generation AND EXISTS(
 SELECT 1 FROM long_task_sources s JOIN messages m ON m.id=s.message_id WHERE s.job_id=long_tasks.job_id
 AND (m.id<=NEW.cleared_through OR m.timestamp<=NEW.expired_through));
END;
-- Нет вызова дополнительного удаления для каждого сообщения без задания.
CREATE TRIGGER long_source_deleted AFTER DELETE ON long_task_sources BEGIN
 DELETE FROM long_tasks WHERE job_id=OLD.job_id;
END;
CREATE TRIGGER long_source_updated AFTER UPDATE OF text,user_id,role ON messages
WHEN OLD.text<>NEW.text OR OLD.user_id<>NEW.user_id OR OLD.role<>NEW.role BEGIN
 DELETE FROM long_tasks WHERE job_id IN (SELECT job_id FROM long_task_sources WHERE message_id=OLD.id);
END;
CREATE TRIGGER long_source_hidden AFTER INSERT ON personal_hidden_messages BEGIN
 DELETE FROM long_tasks WHERE job_id IN (SELECT job_id FROM long_task_sources WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER long_source_revoked AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
 DELETE FROM long_tasks WHERE job_id IN (SELECT job_id FROM long_task_sources WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER long_source_revoked_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome IN ('deleted','mismatch') BEGIN
 DELETE FROM long_tasks WHERE job_id IN (SELECT job_id FROM long_task_sources WHERE message_id=NEW.message_id);
END;
CREATE TRIGGER long_chat_disabled AFTER UPDATE OF enabled ON chats WHEN NEW.enabled=0 BEGIN
 DELETE FROM long_tasks WHERE chat_id=NEW.chat_id;
END;
CREATE TRIGGER long_private_deleted BEFORE DELETE ON private_context_messages BEGIN
 DELETE FROM long_tasks WHERE job_id IN (SELECT job_id FROM long_task_sources WHERE message_id=OLD.message_id);
END;
CREATE TRIGGER long_disabled AFTER UPDATE OF state,pause_reason ON chat_connections
WHEN NEW.state<>'active' AND NEW.pause_reason IS NOT 'startup' BEGIN
 DELETE FROM long_tasks WHERE chat_id=NEW.chat_id AND generation=NEW.generation;
END;
CREATE TRIGGER long_drop AFTER DELETE ON long_tasks BEGIN
 DELETE FROM document_requests WHERE job_id=OLD.job_id AND fingerprint LIKE 'answer:%';
 UPDATE queue_jobs SET state='terminal',outcome='interrupted',owner=NULL,final_budget=0
 WHERE id=OLD.job_id AND state='queued';
END;
`,
} as const;
