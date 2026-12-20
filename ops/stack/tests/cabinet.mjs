// Исполняется внутри тестового кабинета. Сеанс браузера заменяет внешний VK ID.
// Вход мини-приложения использует штатную проверку одноразовой подписи.
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const phase = process.argv[2];
assert.ok(['online', 'offline', 'resumed'].includes(phase));
assert.match(process.env.STACK_INSTALLATION_ID, /^penek(?:182-[a-z0-9]{8}|184-[a-z0-9]{3,20})$/u);
assert.equal(process.env.VK_MINI_APP_ID, '7301');
assert.equal(process.env.BOT_OWNER_ID, 'vk:73');
const origin = process.env.WEB_ORIGIN;
const hosted = process.env.WEB_MINI_ORIGIN;
assert.equal(hosted, 'https://mini.invalid');
const base = 'http://127.0.0.1:5174';
const available = phase !== 'offline';
assert.equal((await fetch(base + '/healthz')).status, 200);
assert.equal((await fetch(base + '/readyz')).status, available ? 200 : 503);
for (const route of ['/', '/mini']) assert.equal((await fetch(base + route)).status, 200);

const db = new DatabaseSync(process.env.WEB_AUTH_DATABASE_PATH);
function browser(id) {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token).digest('base64url');
  db.prepare("INSERT INTO sessions VALUES (?,?,'browser',?)").run(hash, id, Date.now() + 60000);
  return { origin, cookie: '__Host-awesome-owner=' + token };
}
const cookie = browser('vk:73');
const outsider = browser('vk:74');
db.close();
async function request(auth, payload, status = 200, route = '/api/cabinet') {
  const response = await fetch(base + route, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(6000),
  });
  assert.equal(response.status, status, phase + ' ' + (payload.operation ?? route));
  if (status !== 204) return response.json();
}
const params = new URLSearchParams({
  vk_app_id: '7301',
  vk_ref: randomUUID(),
  vk_ts: String(Math.floor(Date.now() / 1000)),
  vk_user_id: '73',
});
params.set(
  'sign',
  createHmac('sha256', 'FAKE_MINI_182_TOKEN').update(params.toString()).digest('base64url'),
);
const login = (status) =>
  request({ origin: hosted }, { launch: params.toString() }, status, '/api/auth/mini');
const { token } = await login(200);
await login(401);
const bearer = { origin: hosted, authorization: 'Bearer ' + token };
const chats = { operation: 'chats' };
await request({ origin }, chats, 401);
await request(outsider, chats, 403);
if (available) {
  const chatId = 'vk:2000000004';
  const list = await request(cookie, chats);
  const chat = list.chats.find((x) => x.chatId === chatId);
  assert.ok(chat);
  const target = { chatId, generation: chat.generation };
  const report = { operation: 'report', period: 'today', ...target };
  const settings = { operation: 'settings', ...target };
  for (const auth of [cookie, bearer]) {
    const data = await request(auth, report);
    assert.equal(data.period, 'today');
    assert.ok(data.points.length > 0);
    assert.match(data.total.requests, /^\d+$/u);
  }
  // После разрыва приёмщик может не подтвердить непрерывность беседы.
  // Отчёт уже доступен, но менять настройки до решения владельца нельзя.
  if (chat.state === 'uncertain') {
    const resume = {
      operation: 'continue_chat',
      ...target,
      revision: chat.revision,
      requestId: 'continue-' + phase,
    };
    await request(cookie, settings, 409);
    await request(outsider, resume, 403);
    assert.equal((await request(bearer, resume)).state, 'done');
  }
  if (phase === 'online') {
    const set = {
      operation: 'set_chat_mode',
      ...target,
      mode: 'silent',
      requestId: 'browser-mode',
    };
    await request(outsider, set, 403);
    assert.equal((await request(cookie, set)).state, 'done');
    assert.equal((await request(bearer, settings)).mode, 'silent');
    assert.equal(
      (await request(bearer, { ...set, mode: 'active', requestId: 'mini-mode' })).state,
      'done',
    );
    await request(cookie, set);
  }
  assert.equal((await request(cookie, settings)).mode, 'active');
} else {
  for (const auth of [cookie, bearer]) {
    assert.deepEqual(await request(auth, chats, 503), { error: 'unavailable' });
    const change = {
      operation: 'set_chat_mode',
      chatId: 'vk:2000000004',
      generation: 1,
      mode: 'silent',
      requestId: 'offline-mode',
    };
    assert.deepEqual(await request(auth, change, 503), { error: 'not_sent' });
  }
}
for (const auth of [cookie, bearer, outsider]) {
  await request(auth, {}, 204, '/api/logout');
  await request(auth, chats, 401);
}
console.log('Кабинет, веб и мини-приложение — ' + phase);
