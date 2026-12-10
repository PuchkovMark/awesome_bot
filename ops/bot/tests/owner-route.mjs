// Временный маршрут одного уже работающего Gateway. В файле отката только изменяемые поля.
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { randomUUID } from 'node:crypto';

const [mode, directory] = process.argv.slice(2);
const path = process.env.OPENCLAW_CONFIG_PATH || '/home/node/.openclaw/openclaw.json';
const saved = join(dirname(path), '.awesome-check-118-route.json');
const config = JSON.parse(readFileSync(path, 'utf8'));
const entry = config.mcp?.servers?.vkbot;
const args = [directory + '/server.mjs', directory + '/acceptance.sock'];
const names = ['status', 'prepare_admin_revoke', 'personal_export', 'owner_request_status'];
const legacy = ['status', 'list_chats', 'chat_usage', 'owner_notices', 'restart', 'force_restart'];
function write(path, value) {
  const temp = path + '.' + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temp, path);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}
if (!/^\/run\/awesome-bot-service\/check118\.[a-zA-Z0-9]+$/u.test(directory))
  throw Error('Недопустимый тестовый путь.');
if (mode === 'apply') {
  if (existsSync(saved)) throw Error('Сначала восстановите сохранённый маршрут 118.');
  if (!entry || entry.command !== 'node' || !equal(entry.args, ['/app/awesome-bot-mcp/server.mjs']))
    throw Error('Текущий маршрут vkbot отличается от штатного.');
  const allow = config.tools?.allow;
  const deny = config.tools?.deny ?? [];
  const includes = entry.toolFilter?.include;
  const exclude = entry.toolFilter?.exclude ?? [];
  const original = equal(includes, legacy);
  if (
    names.some(
      (n) =>
        exclude.includes(n) ||
        deny.includes('vkbot__' + n) ||
        (includes && !original && !includes.includes(n)),
    )
  )
    throw Error('Набор тестовых инструментов ограничен настройками владельца.');
  if (
    Array.isArray(allow) &&
    !legacy.every((n) => allow.includes('vkbot__' + n) || deny.includes('vkbot__' + n)) &&
    !names.every((n) => allow.includes('vkbot__' + n))
  )
    throw Error('Пользовательский allow не разрешает операторскую проверку.');
  const added = Array.isArray(allow)
    ? names.map((n) => 'vkbot__' + n).filter((n) => !allow.includes(n))
    : [];
  write(saved, { directory, args: entry.args, previousFilter: entry.toolFilter ?? null, added });
  entry.args = args;
  entry.toolFilter = { ...entry.toolFilter, include: names };
  if (Array.isArray(allow)) allow.push(...added);
  write(path, config);
} else if (mode === 'restore') {
  if (!existsSync(saved)) process.exit(0);
  const backup = JSON.parse(readFileSync(saved, 'utf8'));
  if (backup.directory !== directory) throw Error('Сохранён маршрут другой проверки.');
  if (entry && equal(entry.args, args)) entry.args = backup.args;
  if (entry && equal(entry.toolFilter?.include, names)) {
    const filter = { ...entry.toolFilter };
    if (backup.previousFilter?.include) filter.include = backup.previousFilter.include;
    else delete filter.include;
    if (Object.keys(filter).length || backup.previousFilter) entry.toolFilter = filter;
    else delete entry.toolFilter;
  }
  if (Array.isArray(config.tools?.allow))
    config.tools.allow = config.tools.allow.filter((n) => !backup.added.includes(n));
  write(path, config);
  unlinkSync(saved);
} else throw Error('Нужно выбрать apply или restore.');
