import { existsSync, readFileSync, writeFileSync, renameSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { tools } from './tools.mjs';
const state = process.env.OPENCLAW_STATE_DIR ?? '/home/node/.openclaw';
const path = '/run/awesome-owner-config/openclaw.json';
const legacy = join(state, 'openclaw.json');
const initial = '/etc/awesome-personal/openclaw.json';
const write = (file, value) => {
  const contents = JSON.stringify(value, null, 2) + '\n';
  if (existsSync(file) && readFileSync(file, 'utf8') === contents) return;
  writeFileSync(file + '.new', contents, { mode: 0o600 });
  renameSync(file + '.new', file);
};
if (!existsSync(path)) {
  const seed = JSON.parse(readFileSync(existsSync(legacy) ? legacy : initial, 'utf8'));
  if (Object.keys(seed.mcp?.servers ?? {}).some((k) => !['vkbot', 'ownerwork'].includes(k)))
    throw Error('Сначала перенесите прежние подключения MCP в проверенный каталог.');
  if (
    seed.mcp?.servers?.vkbot &&
    (seed.mcp.servers.vkbot.command !== 'node' ||
      seed.mcp.servers.vkbot.args?.join(' ') !== '/app/awesome-bot-mcp/server.mjs')
  )
    throw Error('Проверьте существующую запись vkbot.');
  write(path, seed);
  const manifest = '.awesome-bot-service.json';
  if (existsSync(join(state, manifest)))
    copyFileSync(join(state, manifest), join(dirname(path), manifest));
}
const configEnv = {
  ...process.env,
  OPENCLAW_CONFIG_PATH: path,
  AWESOME_BOT_SERVICE: process.env.VK_SERVICE_DIR ? '1' : '0',
  AWESOME_VK_PRIVATE_BRIDGE: process.env.VK_OPERATOR_DIR ? '1' : '0',
};
for (const script of ['configure', 'configure-bridge'])
  execFileSync(process.execPath, ['/app/awesome-bot-mcp/' + script + '.mjs'], {
    env: configEnv,
    stdio: 'inherit',
  });
const cfg = JSON.parse(readFileSync(path, 'utf8'));
(cfg.mcp ??= {}).servers ??= {};
const names = tools.map((t) => t.name);
cfg.mcp.servers.ownerwork = {
  transport: 'stdio',
  command: 'node',
  args: ['/app/awesome-owner-work/mcp.mjs'],
  requestTimeoutMs: 20000,
  toolFilter: { include: names },
};
if (Array.isArray(cfg.tools?.allow))
  for (const name of names.map((n) => 'ownerwork__' + n))
    if (!cfg.tools.allow.includes(name) && !cfg.tools.deny?.includes(name))
      cfg.tools.allow.push(name);
write(path, cfg);
write(legacy, cfg);
