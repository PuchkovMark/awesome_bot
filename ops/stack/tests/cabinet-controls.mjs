import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
const phase = process.argv[2];
assert.equal(process.env.WEB_ORIGIN, 'http://localhost:5173');
for (const path of [
  '/var/lib/penek/data/main.sqlite',
  '/var/lib/gateway/data/gateway.sqlite',
  '/var/run/docker.sock',
  '/run/awesome-bot-admin',
])
  assert.equal(existsSync(path), false);
assert.equal(process.env.VK_TOKEN, undefined);
const headers = { origin: 'http://localhost:5173', 'content-type': 'application/json' };
function browserFor(user) {
  const token = randomBytes(32).toString('base64url');
  const session = new Database(process.env.WEB_AUTH_DATABASE_PATH);
  try {
    session
      .prepare('INSERT INTO sessions VALUES(?,?,?,?)')
      .run(
        createHash('sha256').update(token).digest('base64url'),
        user,
        'browser',
        Date.now() + 60000,
      );
  } finally {
    session.close();
  }
  return { ...headers, cookie: '__Host-awesome-owner=' + token };
}
const browser = browserFor('vk:74');
const post = (path, auth, q) =>
  fetch('http://127.0.0.1:5174/api/' + path, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify(q),
  });
const call = (q, auth = browser) => post('cabinet', auth, q);
async function launch(user) {
  const params = new URLSearchParams({
    vk_app_id: '7301',
    vk_ts: String(Math.floor(Date.now() / 1000)),
    vk_user_id: user,
  });
  params.set(
    'sign',
    createHmac('sha256', 'FAKE_MINI_182_TOKEN').update(params.toString()).digest('base64url'),
  );
  const mini = await post('auth/mini', headers, { launch: params.toString() });
  assert.equal(mini.status, 200);
  return { ...headers, authorization: 'Bearer ' + (await mini.json()).token };
}
async function reminders(room, local) {
  const owner = browserFor('vk:73');
  // Один запуск Mini Apps даёт одну сессию для обеих проверок расписания.
  const author = await launch('74');
  const mine = { operation: 'my_reminders', view: 'local' };
  const group = { operation: 'group_reminders', view: 'owner', ...room };
  const read = async (q, auth) => {
    const response = await call(q, auth);
    assert.equal(response.status, 200, q.operation);
    return response.json();
  };
  const apply = async (role, auth, action, expected) => {
    const base = { ...room, requestId: randomUUID(), expected, action, withResult: true };
    const proof = await read({ ...base, operation: role + '_prepare', ticket: null }, auth);
    assert.equal(proof.result, 'prepared');
    const change = { ...base, operation: role + '_change', ticket: proof.proof };
    const result = await read(change, auth);
    assert.equal(result.result, 'done');
    assert.deepEqual(await read(change, auth), result);
    assert.deepEqual(
      await read(
        { ...room, operation: role + '_receipt', withResult: true, requestId: base.requestId },
        auth,
      ),
      result,
    );
    if (action.kind === 'reminder') return result.target.id;
    assert.equal(result.target, undefined);
  };
  for (const text of ['Отменить встречу', 'Встреча у входа']) {
    const controls = await read({ operation: 'local_controls', ...room }, local);
    const at = new Intl.DateTimeFormat('sv-SE', {
      timeZone: controls.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .format(Date.now() + 86400000)
      .replace(' ', 'T');
    const id = await apply(
      'local',
      local,
      { kind: 'reminder', text, at, draft: null },
      controls.token,
    );
    const chosen = (await read(group, owner)).items.find((r) => String(r.id) === id);
    assert.equal(chosen.mine, false);
    assert.equal(chosen.text, text);
    assert.equal(
      (await read(mine, author)).items.filter((r) => String(r.id) === id && r.mine).length,
      1,
    );
    assert.equal((await read({ ...mine, view: 'owner' }, owner)).items.length, 0);
    if (text === 'Отменить встречу') {
      await apply(
        'owner',
        owner,
        { kind: 'cancelReminder', source: 'group', id: chosen.id },
        chosen.version,
      );
      const cancelled = (await read(mine, local)).items.find((r) => r.id === chosen.id);
      assert.equal(cancelled.state, 'cancelled');
      assert.equal(cancelled.text, null);
    }
  }
}

// Один и тот же прямой запрос выполняется с разными независимыми сеансами.
// При отказе тело ответа не должно раскрывать ни группу, ни поля участника.
async function checkDirectory(room, other, owner) {
  const directory = {
    ...room,
    operation: 'members',
    section: 'activity',
    view: 'local',
    period: 'today',
    limit: 10,
    offset: 0,
    direction: 'desc',
    sort: 'messages',
    directory: { form: 'all', search: '' },
  };
  const card = {
    ...room,
    operation: 'member_card',
    view: 'local',
    period: 'today',
    user: 'vk:76',
    offset: 0,
  };
  const denied = async (query, auth) => {
    const response = await call(query, auth);
    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), { error: 'forbidden' });
  };
  if (phase === 'revoked') {
    await denied(directory, browser);
    await denied(card, browser);
    for (const operation of ['member_check', 'member_stats', 'member_gallery'])
      await denied({ ...card, operation }, browser);
    await denied({ ...room, operation: 'watch', view: 'local', topic: 'members' }, browser);
    return;
  }
  const admin = browserFor('vk:74');
  const listed = await call(directory, admin);
  assert.equal(listed.status, 200);
  const { members, forms } = await listed.json();
  assert.equal(forms.all, forms.empty + forms.filled + forms.unknown);
  const person = members.find((entry) => entry.user === card.user);
  assert.ok(person);
  for (const [view, auth] of [
    ['local', browser],
    ['owner', owner],
  ]) {
    const result = await call({ ...card, view }, auth);
    assert.equal(result.status, 200);
    const { user, profile, profileVersion } = await result.json();
    const check = await call({ ...card, view, operation: 'member_check' }, auth);
    assert.equal(check.status, 200);
    const permission = await check.json();
    assert.equal(permission.profileVersion, profileVersion);
    assert.equal('profile' in permission, false);
    const stats = await call({ ...card, view, operation: 'member_stats' }, auth);
    assert.equal(stats.status, 200);
    assert.equal('profile' in (await stats.json()), false);
    const observe = { ...room, operation: 'watch', view, topic: 'members' };
    const first = await call(observe, auth);
    assert.equal(first.status, 200);
    const snapshot = await first.json();
    assert.equal(snapshot.topic, 'members');
    assert.deepEqual(Object.keys(snapshot.changes).sort(), ['participants', 'profile', 'settings']);
    const wait = new AbortController();
    const pending = fetch('http://127.0.0.1:5174/api/cabinet', {
      method: 'POST',
      headers: auth,
      signal: wait.signal,
      body: JSON.stringify({ ...observe, cursor: snapshot.cursor }),
    }).catch((e) => {
      if (e.name !== 'AbortError') throw e;
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 250);
    });
    wait.abort();
    await pending;
    assert.equal((await call(observe, auth)).status, 200);
    assert.equal(user, card.user);
    assert.equal(profile.status, person.form);
    assert.deepEqual(profile.pairs, []);
    assert.equal(profile.picture, null);
  }
  for (const auth of [owner, browserFor('vk:75'), browserFor('vk:77'), browserFor('vk:78')]) {
    await denied(directory, auth);
    await denied(card, auth);
  }
  await denied({ ...directory, ...other }, admin);
  await denied({ ...card, ...other }, browser);
  await denied({ ...card, generation: room.generation + 1 }, admin);
  await denied({ ...directory, view: 'owner' }, admin);
}

async function checkOwner() {
  const owner = browserFor('vk:73');
  const list = async (operation, auth = owner) => {
    const response = await call({ operation }, auth);
    assert.equal(response.status, 200);
    return (await response.json()).chats;
  };
  const read = async (room, auth = owner) => {
    const response = await call({ operation: 'owner_controls', ...room }, auth);
    assert.equal(response.status, 200);
    return response.json();
  };
  if (phase === 'logout') {
    assert.equal(
      (await call({ operation: 'owner_controls', chatId: 'vk:2000000004', generation: 1 }, owner))
        .status,
      503,
    );
    assert.ok((await post('logout', owner, {})).ok);
    assert.equal((await call({ operation: 'chats' }, owner)).status, 401);
    return;
  }
  const rooms = (await list('chats'))
    .filter((c) => c.kind === 'group')
    .map(({ chatId, generation }) => ({ chatId, generation }))
    .sort((a, b) => a.chatId.localeCompare(b.chatId));
  assert.deepEqual(
    rooms.map((c) => c.chatId),
    ['vk:2000000004', 'vk:2000000005'],
  );
  const [a, b] = rooms;
  if (['connected', 'restored', 'revoked'].includes(phase)) await checkDirectory(a, b, owner);
  assert.deepEqual(await list('member_chats'), []);
  const local = { operation: 'local_controls', ...a };
  assert.equal((await call(local, owner)).status, 403);
  const control = { ...local, operation: 'owner_controls' };
  for (const visitor of [browser, browserFor('vk:75'), browserFor('vk:76'), browserFor('vk:77')]) {
    assert.equal((await call(control, visitor)).status, 403);
  }
  assert.equal((await call(control, headers)).status, 401);
  assert.equal((await call({ ...control, actor: 'vk:73' }, browser)).status, 400);
  assert.equal((await call({ ...control, generation: a.generation + 1 }, owner)).status, 403);
  const before = await read(a);
  const other = await read(b);
  assert.equal(other.welcomeText, null);
  if (phase === 'connected') {
    const mini = await launch('73');
    const roster = await read({ ...a, panel: 'people' }, mini);
    assert.equal(roster.complete, true);
    assert.equal(
      roster.people.some((p) => p.user === 'vk:73'),
      false,
    );
    assert.equal(
      roster.people.some((p) => p.user === 'vk:76' && p.role === 'creator'),
      true,
    );
    const prepare = {
      ...a,
      operation: 'owner_prepare',
      requestId: randomUUID(),
      ticket: null,
      expected: before.token,
      action: { kind: 'disableAutonomous' },
    };
    const confirmation = await (await call(prepare, owner)).json();
    assert.equal(confirmation.result, 'prepared');
    const applied = { ...prepare, operation: 'owner_change', ticket: confirmation.proof };
    assert.equal((await (await call(applied, mini)).json()).result, 'invalid');
    for (let i = 0; i < 2; i++)
      assert.equal((await (await call(applied, owner)).json()).result, 'done');
    const receipt = { ...a, operation: 'owner_receipt', requestId: prepare.requestId };
    assert.equal((await (await call(receipt, owner)).json()).result, 'done');
    assert.equal((await read(a, mini)).autonomousDisabled, true);
    assert.equal((await (await call(local)).json()).autonomousDisabled, true);
    assert.deepEqual(await list('member_chats'), []);
  } else if (phase === 'offline') {
    const update = {
      ...a,
      operation: 'owner_change',
      action: { kind: 'welcome', value: 'Привет с изолированного стенда' },
      ticket: null,
      expected: before.token,
      requestId: randomUUID(),
    };
    assert.equal((await (await call(update, owner)).json()).result, 'done');
    assert.equal((await (await call(local)).json()).welcomeText, update.action.value);
    const roster = await read({ ...a, panel: 'people' });
    assert.equal(roster.complete, false);
    const blocked = {
      ...update,
      requestId: randomUUID(),
      operation: 'owner_prepare',
      expected: roster.token,
      action: { kind: 'kick', user: 'vk:75', at: null },
    };
    assert.equal((await (await call(blocked, owner)).json()).result, 'unavailable');
  } else {
    assert.equal(before.welcomeText, 'Привет с изолированного стенда');
    assert.equal(before.autonomousDisabled, true);
    assert.equal((await read({ ...a, panel: 'people' })).complete, true);
  }
  assert.deepEqual(await read(b), other);
}
if (['connected', 'offline', 'restored', 'revoked', 'logout'].includes(phase)) await checkOwner();
if (phase === 'logout') {
  assert.ok((await post('logout', browser, {})).ok);
  assert.equal((await call({ operation: 'member_chats' })).status, 401);
} else if (phase === 'revoked') {
  assert.equal(
    (
      await call({
        operation: 'group_reminders',
        view: 'local',
        chatId: 'vk:2000000004',
        generation: 1,
      })
    ).status,
    403,
  );
  assert.equal(
    (await call({ operation: 'local_controls', chatId: 'vk:2000000004', generation: 1 })).status,
    403,
  );
} else {
  const list = await call({ operation: 'member_chats' });
  assert.equal(list.status, 200);
  const { chats } = await list.json();
  assert.deepEqual(
    chats.map((c) => c.chatId),
    ['vk:2000000004'],
  );
  const { chatId, generation } = chats[0];
  const read = { operation: 'local_controls', chatId, generation };
  const response = await call(read);
  assert.equal(response.status, 200);
  const controls = await response.json();
  assert.equal(typeof controls.greeting, 'boolean');
  assert.equal((await call({ ...read, chatId: 'vk:2000000005' })).status, 403);
  assert.equal((await call({ operation: 'chats' })).status, 403);
  if (['mute', 'ban', 'lift'].includes(phase)) {
    const actor = 'vk:75';
    const roster = await (await call({ ...read, panel: 'people' })).json();
    const action =
      phase === 'lift'
        ? {
            kind: 'lift',
            user: actor,
            revision: roster.restrictions.find((r) => r.kind === 'mute').revision,
          }
        : { kind: phase, user: actor, at: null };
    const prepare = {
      operation: 'local_prepare',
      chatId,
      generation,
      expected: roster.token,
      action,
      ticket: null,
      requestId: randomUUID(),
    };
    const confirm = await (await call(prepare)).json();
    assert.equal(confirm.result, 'prepared');
    const command = { ...prepare, operation: 'local_change', ticket: confirm.proof };
    const result = await (await call(command)).json();
    assert.equal(result.result, 'done');
    assert.equal((await (await call(command)).json()).result, 'done');
  } else if (phase === 'restored') {
    assert.equal(controls.greeting, true);
    await reminders({ chatId, generation }, browser);
  } else if (phase === 'delivered') {
    const mine = await (await call({ operation: 'my_reminders', view: 'local' })).json();
    const group = await (
      await call(
        { operation: 'group_reminders', view: 'owner', chatId, generation },
        await launch('73'),
      )
    ).json();
    for (const { items } of [mine, group]) {
      assert.deepEqual(items.map((r) => r.state).sort(), ['cancelled', 'delivered']);
      assert.ok(items.every((r) => r.text === null));
    }
  } else {
    const change = {
      operation: 'local_change',
      chatId,
      generation,
      requestId: randomUUID(),
      ticket: null,
      expected: controls.token,
      action: { kind: 'greeting', enabled: phase === 'offline' },
    };
    const result = await call(change);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).result, 'done');
    assert.equal((await (await call(change)).json()).result, 'done');
    if (phase === 'connected') {
      const auth = await launch('74');
      assert.equal((await (await call(read, auth)).json()).greeting, false);
      assert.equal((await (await call(change, auth)).json()).result, 'invalid');
    }
  }
}
console.log('Кабинет, проверка пройдена', phase);
