import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { admission, bootId, checkMarker } from '../runtime/network-admission.mjs';
import {
  checkBridges,
  checkCompose,
  installation,
  marker,
  requireValue,
  roleNames,
} from './installation.mjs';
import { policy, reconcile } from './policy.mjs';

const settings = '/etc/penek-network';
const run = '/run/penek-network';
const execute = (cmd, ...args) =>
  execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: '/usr/sbin:/usr/bin:/sbin:/bin', LANG: 'C' },
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
function withFile(source, f) {
  const dir = mkdtempSync(run + '/rules-');
  try {
    const file = dir + '/rules.nft';
    writeFileSync(file, source, { flag: 'wx', mode: 0o600 });
    return f(file);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

export const nft = {
  read(table) {
    if (
      !execute('nft', 'list', 'tables')
        .split('\n')
        .includes('table inet ' + table)
    )
      return null;
    return execute('nft', '--stateless', 'list', 'table', 'inet', table) + '\n';
  },
  // Получаем эталон печати этой версии nft в одноразовом сетевом пространстве.
  canonical(source, table) {
    return withFile(
      source,
      (path) =>
        execute(
          'unshare',
          '--net',
          'sh',
          '-ec',
          'nft --file "$1" && nft --stateless list table inet "$2"',
          'nft-check',
          path,
          table,
        ) + '\n',
    );
  },
  check(source) {
    withFile(source, (path) => execute('nft', '--check', '--file', path));
  },
  replace(source) {
    withFile(source, (path) => execute('nft', '--file', path));
  },
};

function dockerSnapshot() {
  const ids = (...args) =>
    execute('docker', ...args)
      .split('\n')
      .filter(Boolean);
  const nets = ids('network', 'ls', '--quiet', '--no-trunc');
  const apps = ids('ps', '--quiet', '--no-trunc');
  // Не запрашивать окружение, журналы и секреты контейнеров.
  const format =
    '{"Id":"{{.Id}}","Config":{"Labels":{{json .Config.Labels}},"User":{{json .Config.User}}},' +
    '"NetworkSettings":{"Networks":{{json .NetworkSettings.Networks}}},' +
    '"privileged":{{json .HostConfig.Privileged}},"add":{{json .HostConfig.CapAdd}},' +
    '"drop":{{json .HostConfig.CapDrop}},"readOnly":{{json .HostConfig.ReadonlyRootfs}},' +
    '"ports":{{json .HostConfig.PortBindings}},"mounts":{{json .Mounts}}}';
  return {
    networks: nets.length ? JSON.parse(execute('docker', 'network', 'inspect', ...nets)) : [],
    containers: apps.length
      ? execute('docker', 'inspect', '--type', 'container', '--format', format, ...apps)
          .split('\n')
          .map((row) => JSON.parse(row))
      : [],
  };
}
function trusted(path, dir = false) {
  const stat = lstatSync(path);
  requireValue(
    stat.uid === 0 &&
      !(stat.mode & 0o022) &&
      (dir ? stat.isDirectory() : stat.isFile() && stat.nlink === 1),
    'Нужен закрытый каталог или файл администратора.',
  );
}
function config(path) {
  trusted(path);
  return installation(JSON.parse(readFileSync(path, 'utf8')));
}
export function checkAdmissions(site, boot, create = false) {
  for (const role of roleNames) {
    const path = marker(site, role);
    const expected = admission(site.project, site.prefix, role, boot);
    if (create && !existsSync(path)) {
      writeFileSync(path, expected, { flag: 'wx', mode: 0o444, flush: true });
      chmodSync(path, 0o444);
    }
    checkMarker(path, expected, true);
  }
}

export function protect({ site, links, routes, docker, backend, action, model, issue }) {
  checkBridges(site, links, docker, action === 'verify');
  if (model) checkCompose(site, model);
  const candidate = policy(site, links, routes);
  if (action === 'print') return candidate.source;
  const verify = action === 'verify';
  const changed = reconcile(candidate, backend, !verify);
  issue(!verify);
  return (
    (changed ? 'Правила применены' : 'Правила сверены') +
    '. Допуски проверены. ' +
    (verify ? 'Четыре сети сверены.' : 'Роли после запуска требуют отдельной сверки.') +
    ' Готовность приложений и пробы пакетов проверяются отдельно.'
  );
}

function main([action, project, ...extra]) {
  requireValue(
    ['prepare', 'boot', 'verify', 'print', 'rollback', 'update'].includes(action) &&
      /^[a-z0-9][a-z0-9_-]{0,62}$/.test(project ?? '') &&
      extra.length === 0,
    'Укажите prepare, boot, verify, print, rollback или update и имя проекта.',
  );
  requireValue(process.getuid() === 0, 'Требуются права администратора.');
  trusted(settings, true);
  const current = settings + '/' + project + '.json';
  const path =
    action === 'update'
      ? current + '.pending'
      : action === 'rollback'
        ? current + '.previous'
        : current;
  const site = config(path);
  requireValue(site.project === project, 'Чужая установка.');
  const others = readdirSync(settings)
    .filter((name) => name.endsWith('.json') && name !== project + '.json')
    .map((name) => config(settings + '/' + name));
  installation(site, others);
  if (path !== current && existsSync(current)) {
    const prior = config(current);
    requireValue(
      prior.project === project && prior.prefix === site.prefix,
      'Нельзя менять установку и имена действующих мостов.',
    );
  }
  const links = JSON.parse(execute('ip', '-j', '-d', 'link', 'show'));
  const routes = {};
  for (const family of [4, 6])
    routes['ipv' + family] = JSON.parse(
      execute('ip', '-j', '-' + family, 'route', 'show', 'table', 'all'),
    );
  const docker = action === 'boot' ? null : dockerSnapshot();
  const model = action === 'update' ? JSON.parse(readFileSync(0, 'utf8')) : undefined;
  if (action !== 'print') {
    mkdirSync(run, { recursive: true, mode: 0o755 });
    trusted(run, true);
  }
  const result = protect({
    site,
    links,
    routes,
    docker,
    backend: nft,
    action,
    model,
    issue(create) {
      const dir = run + '/' + project;
      if (create) mkdirSync(dir, { recursive: true, mode: 0o755 });
      trusted(dir, true);
      checkAdmissions(site, bootId(), create);
    },
  });
  if (path !== current) {
    if (action === 'update' && existsSync(current)) copyFileSync(current, current + '.previous');
    renameSync(path, current);
  }
  console.log(result);
}
if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const reason =
      error.status !== undefined
        ? 'Не удалось проверить состояние Linux или Docker.'
        : error.message;
    console.error('Изоляция не подтверждена. ' + reason);
    process.exitCode = 1;
  }
}
