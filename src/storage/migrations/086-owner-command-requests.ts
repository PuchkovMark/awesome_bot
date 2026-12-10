export const ownerCommandRequests = {
  version: 86, name: 'owner-command-requests',
  sql: `
CREATE TABLE recovery_with_source (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  command_id INTEGER NOT NULL CHECK (command_id > 0),
  result TEXT NOT NULL CHECK (result IN ('granted','existing')),
  created_at INTEGER NOT NULL,
  send_id INTEGER NOT NULL UNIQUE,
  state TEXT NOT NULL DEFAULT 'pending_delivery' CHECK (state IN ('pending_delivery','sending','delivered')),
  reason TEXT CHECK (reason IN ('unavailable','unconfirmed','interrupted')),
  attempt INTEGER NOT NULL DEFAULT 0,
  last_retry_command_id INTEGER NOT NULL DEFAULT 0,
  attempted_at INTEGER,
  receipt TEXT,
  source TEXT NOT NULL DEFAULT 'vk' CHECK(source IN ('vk','tui')),
  last_tui_retry_id INTEGER NOT NULL DEFAULT 0,
  UNIQUE (owner_id,source,command_id),
  FOREIGN KEY (chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
INSERT INTO recovery_with_source(id,chat_id,generation,user_id,owner_id,command_id,result,created_at,send_id,state,reason,attempt,last_retry_command_id,attempted_at,receipt) SELECT id,chat_id,generation,user_id,owner_id,command_id,result,created_at,send_id,state,reason,attempt,last_retry_command_id,attempted_at,receipt FROM admin_recovery_operations;
INSERT INTO sqlite_sequence(name,seq) SELECT 'recovery_with_source',seq FROM sqlite_sequence WHERE name='admin_recovery_operations'
  AND NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name='recovery_with_source');
UPDATE sqlite_sequence SET seq=max(seq,coalesce((SELECT seq FROM sqlite_sequence WHERE name='admin_recovery_operations'),0))
  WHERE name='recovery_with_source';
DROP TABLE admin_recovery_operations;
ALTER TABLE recovery_with_source RENAME TO admin_recovery_operations;
CREATE INDEX admin_recovery_scope ON admin_recovery_operations(chat_id,generation);
CREATE TABLE owner_command_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT NOT NULL, request_key TEXT NOT NULL,
  operation TEXT NOT NULL, chat_id TEXT, generation INTEGER, fingerprint TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'working' CHECK(state IN ('working','pending','shown','done','cancelled','expired','stale')),
  card TEXT, ticket TEXT, reference TEXT, expires_at INTEGER, result TEXT, created_at INTEGER NOT NULL,
  UNIQUE(owner_id,request_key)
) STRICT;
CREATE INDEX owner_cards ON owner_command_requests(owner_id,state,id);
CREATE TRIGGER invalidate_owner_requests AFTER DELETE ON chat_connections BEGIN
  UPDATE owner_command_requests SET state='stale',card=NULL,reference=NULL,result=NULL
    WHERE chat_id=OLD.chat_id AND generation=OLD.generation;
END;
`,
} as const;
