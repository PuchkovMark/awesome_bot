export const ownerVkRouting = {
  version: 103, name: 'owner-vk-routing',
  sql: `
-- Независимые от журнала квитанции. Исходные маршруты и их номера отправок не меняются.
ALTER TABLE vk_private_links ADD COLUMN route_key BLOB;
UPDATE vk_private_links SET route_key=randomblob(32) WHERE epoch IS NOT NULL;
CREATE TABLE vk_owner_routes (
  community INTEGER NOT NULL, peer INTEGER NOT NULL, cmid INTEGER NOT NULL,
  epoch TEXT NOT NULL, version TEXT NOT NULL, revision INTEGER NOT NULL, expires INTEGER NOT NULL,
  step TEXT NOT NULL CHECK(step IN ('ask','offer','project','bot','harness','codex','issued','done','cancelled','none','uncertain','invalid','closed','control')),
  target TEXT CHECK(target IN ('bot','harness','codex')), candidate TEXT CHECK(candidate IN ('bot','harness','codex')),
  reply_author TEXT CHECK(reply_author IN ('bot','harness','codex')),
  thread TEXT, question TEXT, projects TEXT, selection INTEGER, original INTEGER,
  PRIMARY KEY(community,peer,cmid),
  FOREIGN KEY(community,peer) REFERENCES vk_private_links(community,peer)
) STRICT;
CREATE TABLE vk_owner_parts (
  community INTEGER NOT NULL, peer INTEGER NOT NULL, epoch TEXT NOT NULL, source TEXT NOT NULL,
  part INTEGER NOT NULL, send_id INTEGER NOT NULL, started_at INTEGER NOT NULL, received INTEGER,
  role TEXT NOT NULL CHECK(role IN ('bot','codex','service')),
  prompt INTEGER, revision INTEGER, thread TEXT, question TEXT, part_count INTEGER, fingerprint TEXT,
  PRIMARY KEY(community,peer,epoch,source,part), UNIQUE(community,peer,send_id),
  UNIQUE(community,peer,received),
  FOREIGN KEY(community,peer) REFERENCES vk_private_links(community,peer)
) STRICT;
`,
};
