import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  lstatSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const tables = {
  gateway: 'gateway_stream',
  penek: 'messages',
  cabinet: 'sessions',
  openclaw: 'agent_databases',
};
const witnessName = '.stack-volume';
const invalid = () => {
  throw Error(
    'Проверьте целостность и принадлежность томов. При утрате данных восстановите комплект.',
  );
};
function syncDirectory(dir) {
  const fd = openSync(dir, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function store(path, record) {
  const temp = join(dirname(path), '.stack-init-' + randomUUID());
  writeFileSync(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx', flush: true });
  renameSync(temp, path);
  syncDirectory(dirname(path));
}
function readFile(path) {
  const info = lstatSync(path);
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    info.size > 16384 ||
    info.uid !== process.getuid() ||
    info.mode & 0o077
  )
    invalid();
  return readFileSync(path, 'utf8');
}
function read(path) {
  return JSON.parse(readFile(path));
}

// Только один из двух процессов может переименовать один и тот же файл.
// Отметку старта не снимают ни остановка, ни пересоздание контейнера.
const markers = {
  held: '.transition',
  open: '.transition-open',
  started: '.transition-started',
  retired: '.transition-retired',
};
function transitionState(init) {
  const files = readdirSync(init).filter((name) => name.startsWith('.transition'));
  if (files.length === 0) return null;
  const state = Object.keys(markers).find((key) => markers[key] === files[0]);
  if (files.length !== 1 || !state) invalid();
  const id = readFile(join(init, files[0]));
  if (!/^[0-9a-f-]{36}$/u.test(id)) invalid();
  return { id, state };
}
function advance(init, id, action) {
  const current = transitionState(init);
  if (!current || current.id !== id) invalid();
  const { state } = current;
  let next = state;
  if (action === 'start' && state === 'open') next = 'started';
  else if (action === 'release' && state === 'held') next = 'open';
  else if (action === 'retire' && ['held', 'open'].includes(state)) next = 'retired';
  else if (
    !(action === 'start' && state === 'started') &&
    !(action === 'release' && state === 'open') &&
    !(action === 'retire' && state === 'retired') &&
    !(action === 'inspect' && ['held', 'open'].includes(state))
  )
    invalid();
  if (next !== state) renameSync(join(init, markers[state]), join(init, markers[next]));
  syncDirectory(init);
  return next;
}
function verifiedDatabase(role, file, community, preparing = false) {
  if (!existsSync(file)) return false;
  const info = lstatSync(file);
  if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1) invalid();
  if (!info.size) return false;
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: preparing ? 150 : 5000 });
    db.exec('BEGIN');
    if (db.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok') invalid();
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(tables[role]))
      return false;
    if (role === 'gateway') {
      const row = db.prepare('SELECT community FROM gateway_stream WHERE id=1').get();
      if (!row) return false;
      if (String(row.community) !== community) invalid();
    }
    if (
      role === 'cabinet' &&
      db.prepare('PRAGMA application_id').get().application_id !== 0x41574231
    )
      invalid();
    return true;
  } catch (error) {
    // Между созданием файла и завершением миграции может идти эксклюзивная
    // запись. Повторяем только SQLITE_BUSY / SQLITE_LOCKED и их расширения.
    if (preparing && error.code === 'ERR_SQLITE_ERROR' && [5, 6].includes(error.errcode & 255))
      return false;
    throw error;
  } finally {
    db?.close();
  }
}

export function prepare(role, env, init = '/var/lib/stack-init', imported = false, control) {
  const file =
    role === 'openclaw'
      ? join(env.OPENCLAW_STATE_DIR, 'state/openclaw.sqlite')
      : role === 'cabinet'
        ? env.WEB_AUTH_DATABASE_PATH
        : env.DATABASE_PATH;
  const dirs =
    role === 'openclaw'
      ? [env.OPENCLAW_STATE_DIR, env.OPENCLAW_WORKSPACE || '/workspace']
      : role === 'penek'
        ? [dirname(file), env.DOCUMENT_WORKSPACE_DIR]
        : [dirname(file)];
  if (!env.STACK_INSTALLATION_ID || !Object.hasOwn(tables, role)) invalid();
  const manifest = join(init, 'installation.json');
  const transition = transitionState(init);
  if (control && (!imported || transition?.id !== control.id)) invalid();
  if (!imported && transition && !['open', 'started'].includes(transition.state)) invalid();
  const target = [1, role, env.STACK_INSTALLATION_ID, env.BOT_OWNER_ID, env.VK_GROUP_ID];
  for (const dir of [init, ...dirs]) {
    const info = lstatSync(dir);
    if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o077) invalid();
  }
  const empty = (dir) =>
    readdirSync(dir).every((name) => /^\.stack-init-[0-9a-f-]{36}$/u.test(name));
  if (!existsSync(manifest)) {
    if (control || (transition && transition.state !== 'held')) invalid();
    if (!imported && (!empty(init) || !dirs.every(empty))) invalid();
    if (imported && !verifiedDatabase(role, file, env.VK_GROUP_ID)) invalid();
    store(manifest, { target, id: randomUUID(), phase: 'preparing', handoff: transition?.id });
  }
  const record = read(manifest);
  if (
    !['preparing', 'ready'].includes(record.phase) ||
    JSON.stringify(record.target) !== JSON.stringify(target) ||
    record.handoff !== transition?.id ||
    (control && (record.phase !== 'ready' || record.id !== control.volume)) ||
    !record.id
  )
    invalid();
  const ready = record.phase === 'ready';
  for (const [index, dir] of dirs.entries()) {
    const path = join(dir, witnessName);
    if (!existsSync(path)) {
      if (ready || (!imported && !empty(dir))) invalid();
      store(path, { index, id: record.id });
    }
    const tag = read(path);
    if (tag.id !== record.id || tag.index !== index) invalid();
  }
  // Профиль открывается только для чтения. Повторное создание тома с
  // заводскими настройками не должно скрыть утрату настроек оператора.
  const profile = () => {
    if (role !== 'openclaw' || !env.OPENCLAW_CONFIG_PATH) return null;
    const hash = createHash('sha256');
    for (const path of [
      env.OPENCLAW_CONFIG_PATH,
      join(dirname(env.OPENCLAW_CONFIG_PATH), 'layout.json'),
    ]) {
      const stat = lstatSync(path, { bigint: true });
      if (!stat.isFile()) invalid();
      hash.update(String(stat.ino) + ':' + String(stat.birthtimeNs) + ':');
      hash.update(readFileSync(path));
    }
    return hash.digest('hex');
  };
  function complete() {
    if (!verifiedDatabase(role, file, env.VK_GROUP_ID, !ready && !imported)) return false;
    const active = profile();
    if (ready && record.profile !== active) invalid();
    if (!ready) store(manifest, { ...record, phase: 'ready', profile: active });
    return true;
  }
  if (transition && !imported) {
    if (!ready) invalid();
    advance(init, record.handoff, 'start');
  }
  if (ready && !complete()) invalid();
  const state = control ? advance(init, control.id, control.action) : transition?.state;
  return { ready, complete, volume: record.id, state };
}
