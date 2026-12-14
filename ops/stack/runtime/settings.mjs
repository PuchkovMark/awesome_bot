import { lstatSync, readFileSync } from 'node:fs';

// Файл — один на сервис. Не допускаем NODE_OPTIONS, переопределение путей,
// добавление переменных соседей и интерполяцию содержимого оболочкой.
const keys = {
  gateway: ['VK_TOKEN'],
  penek: [
    'OPENCODE_API_KEY',
    'LLM_SESSION_SECRET',
    'OPENAI_API_KEY',
    'SERPER_API_KEY',
    'TAVILY_API_KEY',
  ],
  cabinet: ['VK_MINI_APP_SECRET'],
  openclaw: ['OPENCODE_API_KEY', 'HARNESS_GATEWAY_TOKEN'],
};
const required = {
  gateway: ['VK_TOKEN', 'VK_GROUP_ID', 'BOT_OWNER_ID'],
  penek: [
    'OPENCODE_API_KEY',
    'LLM_SESSION_SECRET',
    'BOT_OWNER_ID',
    'VK_GROUP_ID',
    'LLM_MODEL',
    'MODEL_CONTEXT_TOKENS',
  ],
  cabinet: ['BOT_OWNER_ID', 'WEB_ORIGIN'],
  openclaw: ['OPENCODE_API_KEY', 'HARNESS_GATEWAY_TOKEN', 'LLM_MODEL'],
};

export function settings(role, env, file = '/run/secrets/settings') {
  const allowed = keys[role];
  const values = { ...env };
  const fail = (key) => {
    throw Error(`${role} — проверьте ${key}.`);
  };
  let raw;
  try {
    const info = lstatSync(file);
    if (info.isCharacterDevice() && info.rdev === 259)
      raw = ''; // /dev/null по умолчанию
    else if (
      info.isFile() &&
      info.size < 32768 &&
      info.uid === process.getuid() &&
      (info.mode & 0o077) === 0
    )
      raw = readFileSync(file, 'utf8');
  } catch {
    /* Не раскрывать путь или значение в диагностике. */
  }
  if (raw === undefined) fail(role.toUpperCase() + '_SETTINGS_FILE (0400 или 0600)');
  const seen = new Set();
  for (const line of raw.split(/\r?\n/u)) {
    if (!line || line.trimStart().startsWith('#')) continue;
    const index = line.indexOf('=');
    const key = line.slice(0, index);
    if (!allowed.includes(key) || index <= 0 || seen.has(key) || line.includes('\0'))
      fail(role.toUpperCase() + '_SETTINGS_FILE');
    seen.add(key);
    values[key] = line.slice(index + 1);
  }
  const check = required[role].slice();
  if (role === 'cabinet' && values.VK_MINI_APP_ID) check.push('VK_MINI_APP_SECRET');
  for (const key of check) {
    const value = values[key];
    if (!value?.trim() || value.startsWith('replace-with-')) fail(key);
    if (key === 'BOT_OWNER_ID' && !/^vk:[1-9]\d*$/u.test(value)) fail(key);
    if ((key === 'VK_GROUP_ID' || key === 'MODEL_CONTEXT_TOKENS') && !/^[1-9]\d*$/u.test(value))
      fail(key);
  }
  if (role === 'openclaw') {
    values.OPENCLAW_GATEWAY_TOKEN = values.HARNESS_GATEWAY_TOKEN;
    delete values.HARNESS_GATEWAY_TOKEN;
  }
  return values;
}
