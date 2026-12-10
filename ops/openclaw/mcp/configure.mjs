import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { tools } from './tools.mjs';

const path = process.env.OPENCLAW_CONFIG_PATH;
const manifest = join(dirname(path), '.awesome-bot-service.json');
const enabled = process.env.AWESOME_BOT_SERVICE === '1';
const names = tools.map(({ name }) => name);
const entry = {
  transport: 'stdio',
  command: 'node',
  args: ['/app/awesome-bot-mcp/server.mjs'],
  requestTimeoutMs: 100_000,
  toolFilter: { include: names },
};
function save(file, value) {
  const tmp = join(dirname(file), '.awesome-service-' + randomUUID());
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
function configure() {
  if (!enabled && !existsSync(manifest)) return;
  const config = JSON.parse(readFileSync(path, 'utf8'));
  const existing = config.mcp?.servers?.vkbot;
  let installed = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')) : null;
  if (enabled) {
    if (installed && installed.applied) return;
    if (existing && !isDeepStrictEqual(existing, entry))
      throw Error('Имя сервера vkbot уже занято в настройках OpenClaw.');
    const allow = config.tools?.allow;
    const add = Array.isArray(allow)
      ? names.map((name) => 'vkbot__' + name).filter((name) => !allow.includes(name))
      : [];
    installed ??= {
      ownServer: !existing,
      added: add,
      applied: false,
      hadMcp: !!config.mcp,
      hadServers: !!config.mcp?.servers,
    };
    save(manifest, installed);
    (config.mcp ??= {}).servers ??= {};
    config.mcp.servers.vkbot ??= entry;
    if (Array.isArray(allow))
      for (const name of installed.added) if (!allow.includes(name)) allow.push(name);
    save(path, config);
    save(manifest, { ...installed, applied: true });
    return;
  }
  if (installed.ownServer && isDeepStrictEqual(existing, entry)) delete config.mcp.servers.vkbot;
  if (!installed.hadServers && config.mcp?.servers && !Object.keys(config.mcp.servers).length)
    delete config.mcp.servers;
  if (!installed.hadMcp && config.mcp && !Object.keys(config.mcp).length) delete config.mcp;
  if (Array.isArray(config.tools?.allow))
    config.tools.allow = config.tools.allow.filter((name) => !installed.added.includes(name));
  save(path, config);
  unlinkSync(manifest);
}
configure();
