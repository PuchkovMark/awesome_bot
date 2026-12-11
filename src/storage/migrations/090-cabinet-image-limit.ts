export const cabinetImageLimit={version:90,name:'cabinet-image-limit',sql:`
CREATE TABLE chat_image_limit_notices(
  chat_id TEXT NOT NULL,generation INTEGER NOT NULL,at INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('author','chat','both')),
  PRIMARY KEY(chat_id,generation),
  FOREIGN KEY(chat_id,generation) REFERENCES chat_connections(chat_id,generation) ON DELETE CASCADE
) STRICT;` } as const;
