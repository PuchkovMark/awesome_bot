export const cabinetResets = {
  version: 89, name:'cabinet-resets',
  sql:`
CREATE TABLE cabinet_resets (
  owner TEXT NOT NULL, request_id TEXT NOT NULL, binding TEXT NOT NULL,
  chat_id TEXT NOT NULL, generation INTEGER NOT NULL, revision INTEGER NOT NULL,
  ticket TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('prepared','shown','confirmed','cancelled')),
  expires_at INTEGER NOT NULL, PRIMARY KEY(owner,request_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX cabinet_resets_expiry ON cabinet_resets(expires_at);
`,
} as const;
