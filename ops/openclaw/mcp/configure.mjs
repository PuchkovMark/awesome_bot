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
    const legacy = [
      'status',
      'list_chats',
      'chat_usage',
      'owner_notices',
      'restart',
      'force_restart',
    ];
    const previous = installed?.known ?? (installed ? legacy : []);
    if (installed?.applied && isDeepStrictEqual(previous, names)) return;
    if (!installed && existing && !isDeepStrictEqual(existing, entry))
      throw Error('Имя сервера vkbot уже занято в настройках OpenClaw.');
    const allow = config.tools?.allow;
    const deny = config.tools?.deny ?? [];
    const complete =
      !installed ||
      previous.every(
        (n) =>
          !Array.isArray(allow) || allow.includes('vkbot__' + n) || deny.includes('vkbot__' + n),
      );
    const newNames = names.filter((n) => !previous.includes(n));
    const add =
      Array.isArray(allow) && complete
        ? newNames.map((n) => 'vkbot__' + n).filter((n) => !allow.includes(n) && !deny.includes(n))
        : [];
    const standard =
      existing &&
      existing.command === entry.command &&
      isDeepStrictEqual(existing.args, entry.args);
    const expand =
      installed?.ownServer && standard && isDeepStrictEqual(existing.toolFilter?.include, previous);
    const oldPending = installed && !installed.applied && !installed.pending;
    installed ??= {
      ownServer: !existing,
      added: [],
      hadMcp: !!config.mcp,
      hadServers: !!config.mcp?.servers,
    };
    const pending = installed.pending ?? {
      create: !existing && !installed.applied,
      expand,
      previous,
      add: oldPending ? [...new Set([...installed.added, ...add])] : add,
    };
    save(manifest, { ...installed, pending, applied: false });
    if (pending.create) {
      (config.mcp ??= {}).servers ??= {};
      config.mcp.servers.vkbot ??= entry;
    } else if (
      pending.expand &&
      existing &&
      isDeepStrictEqual(existing.toolFilter?.include, pending.previous)
    ) {
      existing.toolFilter.include = names;
    }
    if (Array.isArray(allow))
      for (const n of pending.add) if (!allow.includes(n) && !deny.includes(n)) allow.push(n);
    save(path, config);
    delete installed.pending;
    save(manifest, {
      ...installed,
      added: [...new Set([...installed.added, ...pending.add])],
      known: names,
      applied: true,
    });
    return;
  }
  if (
    installed.ownServer &&
    [
      names,
      installed.known,
      installed.pending?.previous,
      ['status', 'list_chats', 'chat_usage', 'owner_notices', 'restart', 'force_restart'],
    ].some(
      (include) => include && isDeepStrictEqual(existing, { ...entry, toolFilter: { include } }),
    )
  )
    delete config.mcp.servers.vkbot;
  if (!installed.hadServers && config.mcp?.servers && !Object.keys(config.mcp.servers).length)
    delete config.mcp.servers;
  if (!installed.hadMcp && config.mcp && !Object.keys(config.mcp).length) delete config.mcp;
  if (Array.isArray(config.tools?.allow))
    config.tools.allow = config.tools.allow.filter(
      (name) => ![...installed.added, ...(installed.pending?.add ?? [])].includes(name),
    );
  save(path, config);
  unlinkSync(manifest);
}
configure();
