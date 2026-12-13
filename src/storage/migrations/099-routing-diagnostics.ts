export const routingDiagnostics = {
  version:99, name:'routing-diagnostics',
  sql:`
CREATE TABLE routing_diagnostics(
 message_id INTEGER PRIMARY KEY,
 chat_id TEXT NOT NULL,
 generation INTEGER NOT NULL,
 reason TEXT NOT NULL CHECK(reason IN ('not_addressed','assessment','queue_full','restricted','unavailable')),
 received_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 FOREIGN KEY(message_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
CREATE INDEX routing_expiry ON routing_diagnostics(chat_id,generation,expires_at);
CREATE INDEX routing_expiry_global ON routing_diagnostics(expires_at);
CREATE TRIGGER routing_hidden AFTER INSERT ON personal_hidden_messages BEGIN
 DELETE FROM routing_diagnostics WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER routing_recovery AFTER INSERT ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM routing_diagnostics WHERE message_id=NEW.message_id;
END;
CREATE TRIGGER routing_recovery_update AFTER UPDATE OF outcome ON recap_recovery_sources WHEN NEW.outcome='deleted' BEGIN
 DELETE FROM routing_diagnostics WHERE message_id=NEW.message_id;
END;
`,
} as const;
