import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  readdirSync,
  chmodSync,
  lstatSync,
  copyFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tools } from './mcp/tools.mjs';

process.umask(0o077);
const bin = dirname(fileURLToPath(import.meta.url));
const [dir, ...flags] = process.argv.slice(2);
const root = resolve(dir);
const bot = flags.includes('--bot');
const fresh = flags.includes('--fresh');
const bridge = flags.includes('--private');
if ((bridge && !bot) || flags.some((f) => !['--fresh', '--private', '--bot'].includes(f)))
  throw Error('Параметры: [--fresh] [--bot [--private]]');
const state = join(root, 'state'),
  live = join(root, 'live');
const active = join(live, 'openclaw.json');
const backup = join(state, 'openclaw.json');
const write = (file, data) => {
  const temp = join(dirname(file), '.config-' + randomUUID());
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  renameSync(temp, file);
};
if (fresh) {
  if (existsSync(join(dirname(root), 'postgres')) || existsSync(join(dirname(root), 'workspace')))
    throw Error('Есть прежняя установка. Сначала перенесите данные.');
  mkdirSync(root);
  for (const folder of [state, live, join(root, 'workspace')]) mkdirSync(folder);
} else {
  if (existsSync(join(root, '.incomplete')) || existsSync(join(state, '.restore-in-progress')))
    throw Error('Не завершено восстановление.');
  execFileSync('python3', [join(bin, 'migration/layout.py'), root, 'sqlite']);
}
for (const directory of [root, state, live, join(root, 'workspace')]) {
  if (!lstatSync(directory).isDirectory()) throw Error('Недопустимый каталог');
  chmodSync(directory, 0o700);
}
const source = fresh ? join(bin, 'openclaw.json') : existsSync(active) ? active : backup;
const cfg = JSON.parse(readFileSync(source, 'utf8'));
if (
  cfg.database?.engine !== 'sqlite' ||
  Object.keys(cfg.mcp?.servers ?? {}).some((k) => !['ownerwork', 'vkbot'].includes(k))
)
  throw Error('Проверьте движок и MCP.');
cfg.database = { engine: 'sqlite' };
if (cfg.mcp?.servers) delete cfg.mcp.servers.ownerwork;
if (Array.isArray(cfg.tools?.allow))
  cfg.tools.allow = cfg.tools.allow.filter((n) => !n.startsWith('ownerwork__'));
const old = cfg.mcp?.servers?.vkbot;
if (
  old &&
  (old.command !== 'node' ||
    old.args?.length !== 1 ||
    old.args[0] !== '/app/awesome-bot-mcp/server.mjs')
)
  throw Error('Проверьте vkbot.');
const manifest = '.awesome-bot-service.json';
if (!existsSync(active) && existsSync(join(state, manifest)))
  copyFileSync(join(state, manifest), join(live, manifest));
write(active, cfg);
for (const script of ['configure', 'configure-bridge'])
  execFileSync(process.execPath, [join(bin, 'mcp', script + '.mjs')], {
    env: {
      OPENCLAW_CONFIG_PATH: active,
      AWESOME_BOT_SERVICE: bot ? '1' : '0',
      AWESOME_VK_PRIVATE_BRIDGE: bridge ? '1' : '0',
    },
  });
const current = JSON.parse(readFileSync(active, 'utf8'));
if (
  bridge &&
  (!current.plugins?.allow?.includes('awesome-vk-private') ||
    !tools.every(({ name }) => current.mcp?.servers?.vkbot?.toolFilter?.include.includes(name)))
)
  throw Error('Проверьте доступность лички и инструментов.');
write(backup, current);
write(join(live, 'layout.json'), {
  format: 1,
  bot,
  private: bridge,
  delivery: existsSync(join(state, 'vk-private-delivery.sqlite')),
  credentials: existsSync(join(state, 'client/credentials.sqlite')),
  initiallyEmpty: fresh || !existsSync(join(state, 'agents')),
  agents: existsSync(join(state, 'agents'))
    ? readdirSync(join(state, 'agents')).filter((name) =>
        existsSync(join(state, 'agents', name, 'agent/openclaw-agent.sqlite')),
      )
    : [],
});
if (fresh) write(join(state, '.first-start'), true);
