import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { tools } from './tools.mjs';
const path = process.env.OPENCLAW_CONFIG_PATH;
const cfg = JSON.parse(readFileSync(path, 'utf8'));
const id = 'awesome-vk-private',
  location = '/opt/awesome-vk-private';
const service = cfg.mcp?.servers?.vkbot;
const allowed = cfg.tools?.allow,
  denied = cfg.tools?.deny ?? [];
const enabled =
  process.env.AWESOME_VK_PRIVATE_BRIDGE === '1' &&
  process.env.AWESOME_BOT_SERVICE === '1' &&
  service?.command === 'node' &&
  service.args?.[0] === '/app/awesome-bot-mcp/server.mjs' &&
  tools.every(
    (t) =>
      (!service.toolFilter?.include || service.toolFilter.include.includes(t.name)) &&
      !service.toolFilter?.exclude?.includes(t.name) &&
      (!allowed || allowed.includes('vkbot__' + t.name)) &&
      !denied.includes('vkbot__' + t.name),
  ) &&
  !cfg.plugins?.deny?.includes(id);
const old = JSON.stringify(cfg);
if (enabled) {
  const plugins = (cfg.plugins ??= {});
  const paths = ((plugins.load ??= {}).paths ??= []);
  if (!paths.includes(location)) paths.push(location);
  if (Array.isArray(plugins.allow) && !plugins.allow.includes(id)) plugins.allow.push(id);
} else {
  if (cfg.plugins?.load?.paths?.includes(location))
    cfg.plugins.load.paths = cfg.plugins.load.paths.filter((p) => p !== location);
  if (cfg.plugins?.allow?.includes(id))
    cfg.plugins.allow = cfg.plugins.allow.filter((p) => p !== id);
}
if (JSON.stringify(cfg) !== old) {
  writeFileSync(path + '.bridge.tmp', JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  renameSync(path + '.bridge.tmp', path);
}
