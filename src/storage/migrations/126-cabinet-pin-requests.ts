export const cabinetPins={
 version:126,name:'cabinet-pin-requests',sql:`
CREATE TABLE cabinet_pins(
 request_id TEXT PRIMARY KEY REFERENCES cabinet_control_requests(request_id) ON DELETE CASCADE,
 chat_id TEXT NOT NULL,generation INTEGER NOT NULL,target_id INTEGER NOT NULL,target_hash TEXT NOT NULL,
 previous_id TEXT,previous_hash TEXT,manual INTEGER NOT NULL,
 FOREIGN KEY(target_id,chat_id) REFERENCES messages(id,chat_id) ON DELETE CASCADE,
 FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;
`,
} as const;
