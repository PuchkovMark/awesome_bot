export const vkPrivateBridge = {
  version: 87, name: 'vk-private-bridge',
  sql: `
CREATE TABLE vk_private_links (
  community INTEGER NOT NULL, peer INTEGER NOT NULL, epoch TEXT, boundary INTEGER NOT NULL DEFAULT 0,
  code_hash TEXT, expires_at INTEGER, PRIMARY KEY(community,peer)
) STRICT;
CREATE TABLE vk_private_routes (
  community INTEGER NOT NULL, peer INTEGER NOT NULL, cmid INTEGER NOT NULL, epoch TEXT,
  route TEXT NOT NULL CHECK(route IN ('bot','harness','pair')),
  state TEXT NOT NULL CHECK(state IN ('pending','done','cancelled','unconfirmed')),
  PRIMARY KEY(community,peer,cmid)
) STRICT;
CREATE INDEX vk_private_pending ON vk_private_routes(community,peer,epoch,state,cmid);
CREATE TABLE vk_private_deliveries (
  community INTEGER NOT NULL, peer INTEGER NOT NULL, cmid INTEGER NOT NULL, part INTEGER NOT NULL,
  send_id INTEGER NOT NULL, started_at INTEGER NOT NULL, received INTEGER,
  PRIMARY KEY(community,peer,cmid,part), UNIQUE(community,peer,send_id),
  FOREIGN KEY(community,peer,cmid) REFERENCES vk_private_routes(community,peer,cmid)
) STRICT;
`,
};
