import { existsSync, lstatSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const state = process.env.OPENCLAW_STATE_DIR;
const path = process.env.OPENCLAW_CONFIG_PATH;
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const assert = (ok) => {
  if (!ok)
    throw Error(
      'Некорректная установка SQLite. Не запускайте пустую базу. Проверьте перенос и комплект.',
    );
};
assert(process.getuid() !== 20178 && !process.getgroups().includes(20178));
const config = read(path);
const layout = read(join(dirname(path), 'layout.json'));
assert(
  layout.format === 1 &&
    config.database.engine === 'sqlite' &&
    !config.database.postgres &&
    !config.mcp?.servers?.ownerwork &&
    !config.tools?.allow?.some((t) => t.startsWith('ownerwork__')),
);
assert(
  layout.bot === (process.env.AWESOME_BOT_SERVICE === '1') &&
    layout.private === (process.env.AWESOME_VK_PRIVATE_BRIDGE === '1'),
);
for (const marker of ['.restore-in-progress', '.incomplete', '.owner-restore-pending'])
  assert(!existsSync(join(state, marker)));
const global = join(state, 'state/openclaw.sqlite');
const first = join(state, '.first-start');
if (existsSync(first)) {
  assert(
    !existsSync(global) && !existsSync(join(state, 'agents')) && !existsSync(join(state, 'client')),
  );
  unlinkSync(first);
} else {
  function check(file, table) {
    assert(lstatSync(file).isFile());
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const has = (t) =>
        !!db.prepare('SELECT 1 FROM sqlite_schema WHERE type = ? AND name = ?').get('table', t);
      assert(has(table) && !has('openclaw_engine_anchor'));
    } finally {
      db.close();
    }
  }
  check(global, 'agent_databases');
  const catalog = new DatabaseSync(global, { readOnly: true });
  const agents = new Set(layout.agents);
  try {
    for (const row of catalog.prepare('SELECT agent_id FROM agent_databases').all())
      agents.add(row.agent_id);
  } finally {
    catalog.close();
  }
  if (existsSync(join(state, 'agents')))
    for (const entry of readdirSync(join(state, 'agents'), { withFileTypes: true })) {
      assert(!entry.isSymbolicLink());
      if (
        entry.isDirectory() &&
        existsSync(join(entry.parentPath, entry.name, 'agent/openclaw-agent.sqlite'))
      )
        agents.add(entry.name);
    }
  assert(agents.size > 0 || layout.initiallyEmpty);
  for (const agent of agents) {
    assert(/^[A-Za-z0-9_-]+$/.test(agent));
    check(join(state, 'agents', agent, 'agent/openclaw-agent.sqlite'), 'transcript_events');
  }
  if (layout.delivery) assert(lstatSync(join(state, 'vk-private-delivery.sqlite')).isFile());
  if (layout.credentials)
    check(join(state, 'client/credentials.sqlite'), 'client_credential_migration');
}
