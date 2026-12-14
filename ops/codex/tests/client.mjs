import { once } from 'node:events';
import { mkdirSync, chmodSync } from 'node:fs';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixture } from './fixture.mjs';
import { registry } from '../subscriptions.mjs';
import { assistant, run } from '../client.mjs';

async function setup(t) {
  const { client, workspace, requests, dir } = await fixture(t);
  const desktop = await client(),
    app = await client();
  const store = registry(dir);
  const notes = [];
  store.addProject('Тест', workspace);
  const handler = assistant({
    app,
    store,
    dir,
    peer: 73,
    community: 314,
    send: (m) => {
      if (m.kind === 'notification') notes.push(m);
    },
  });
  t.after(() => {
    handler.close();
    store.close();
  });
  await handler.sync('epoch');
  let n = 0;
  const make = (text, fields = {}) => ({
    kind: 'request',
    epoch: 'epoch',
    peer: 73,
    community: 314,
    cmid: ++n,
    id: 'vk:314:73:' + n,
    text,
    ...fields,
  });
  const launch = async (text = 'Начало') => {
    const { thread } = await desktop.call('thread/start', {
      cwd: workspace,
      approvalPolicy: 'never',
      sandbox: 'read-only',
    });
    await desktop.call('turn/start', { threadId: thread.id, input: [{ type: 'text', text }] });
    await desktop.wait('turn/completed', thread.id);
    return thread.id;
  };
  return { store, handler, desktop, notes, make, launch, requests, workspace, dir };
}

test('Два выбора владельца, третий диалог отключён. Подтверждение на компьютере и в VK, отзыв, повтор', async (t) => {
  const { desktop, store, handler, notes, launch, make, requests } = await setup(t);
  const ids = [await launch(), await launch(), await launch()];
  const rows = ids.slice(0, 2).map((id, i) => store.choose(id, 'Тест', 'Задача ' + i, 'epoch'));
  await handler.sync('epoch');
  assert.equal(notes.length, 0);
  desktop.log.length = 0;
  for (const threadId of ids)
    await desktop.call('turn/start', {
      threadId,
      input: [{ type: 'text', text: 'Задай вопрос' }],
      collaborationMode: {
        mode: 'plan',
        settings: { model: 'gpt-5.4', developer_instructions: null, reasoning_effort: null },
      },
    });
  for (const threadId of ids) await desktop.wait('item/tool/requestUserInput', threadId);
  for (let i = 0; i < 20 && notes.length < 2; i++) await delay(50);
  assert.equal(notes.length, 2);
  for (const row of [...rows].reverse()) {
    const note = notes.find((n) => n.thread === row.ref);
    assert.ok(note.text.includes('Продолжить?'));
    const r = make('Продолжай', { thread: row.ref, question: note.question });
    assert.equal((await handler.request({ ...r, peer: 1 })).kind, 'closed');
    assert.equal((await handler.request(make('Пока занят', { thread: row.ref }))).kind, 'closed');
    const response = await handler.request(r);
    assert.equal(response.kind, 'reply');
    assert.equal((await handler.request(r)).kind, 'unconfirmed');
    await desktop.wait('turn/completed', row.thread);
    assert.equal(
      (await handler.request(make('ещё', { thread: row.ref, question: note.question }))).kind,
      'closed',
    );
  }
  assert.equal(
    requests.filter((r) =>
      r.input.some(
        (i) => i.type === 'function_call_output' && JSON.stringify(i).includes('Продолжай'),
      ),
    ).length,
    2,
  );
  assert.equal(notes.length, 2);
  store.send(rows[0].ref, 'по просьбе');
  await handler.sync('epoch');
  assert.equal(notes.at(-1).text, 'по просьбе');
  store.revoke(rows[0].ref);
  assert.equal((await handler.request(make('продолжай', { thread: rows[0].ref }))).kind, 'closed');
  await handler.sync('другая');
  assert.equal(store.list('epoch').length, 0);
});
test('Один новый диалог с файлом в выбранном проекте и продолжение без повышения прав', async (t) => {
  const { handler, store, make, requests, notes, dir } = await setup(t);
  assert.equal((await handler.request(make('создай'))).kind, 'project');
  assert.equal(
    (await handler.request(make('чужой', { project: join(dir, 'project') }))).kind,
    'closed',
  );
  const r = make('открой', {
    project: 'Тест',
    files: [{ name: '../../не путь.pdf', data: 'cGRm', type: 'application/octet-stream' }],
  });
  const reply = await handler.request(r);
  assert.equal(reply.kind, 'reply');
  assert.equal(store.list('epoch').length, 1);
  assert.equal((await handler.request(r)).kind, 'unconfirmed');
  assert.equal((await handler.request(make('продолжи', { thread: reply.thread }))).kind, 'reply');
  assert.equal(requests.length, 2);
  assert.equal(notes.length, 0);
  assert.equal(store.list('epoch').length, 1);
});

test(
  'Клиент сам приходит за задачей. После обрыва не повторяет работу и отвергает чужие поручения',
  { timeout: 25000 },
  async (t) => {
    const { dir, workspace, requests, socket: appPath } = await fixture(t);
    const channel = join(dir, 'messages');
    mkdirSync(channel, { mode: 0o700 });
    const path = join(channel, 'owner.sock');
    const server = createServer();
    server.listen(path);
    await once(server, 'listening');
    chmodSync(path, 0o600);
    let store = registry(dir);
    store.addProject('Тест', workspace);
    let connection;
    let task;
    t.after(async () => {
      connection?.destroy();
      server.close();
      await task;
      store.close();
    });
    const start = async () => {
      const incoming = once(server, 'connection');
      task = run({ store, dir, path, appPath, peer: 73, community: 314 });
      [connection] = await incoming;
      const lines = createInterface({ input: connection })[Symbol.asyncIterator]();
      const receive = async () => JSON.parse((await lines.next()).value);
      const send = (message) => connection.write(JSON.stringify(message) + '\n');
      send({ kind: 'link', version: 1, community: 314, peer: 73, epoch: 'owner' });
      assert.deepEqual(await receive(), {
        kind: 'ready',
        version: 1,
        community: 314,
        peer: 73,
        epoch: 'owner',
        projects: ['Тест'],
      });
      return { send, receive };
    };
    const req = {
      kind: 'request',
      id: 'vk:314:73:2',
      epoch: 'owner',
      community: 314,
      peer: 73,
      cmid: 2,
      project: 'Тест',
      text: 'Задача из VK',
    };
    const first = await start();
    first.send({ ...req, kind: 'shell', text: 'недопустимая команда' });
    first.send({ ...req, peer: 111 });
    assert.equal((await first.receive()).kind, 'closed');
    assert.equal(requests.length, 0);
    first.send(req);
    const reply = await first.receive();
    assert.equal(reply.kind, 'reply');
    // Потеря квитанции уведомления: его неизменный ключ переживает
    // новый клиент. Повтор запроса не означает второй запуск задачи.
    store.choose(store.get(reply.thread, 'owner').thread, 'Тест', 'Запрос', 'owner');
    store.send(reply.thread, 'Решение владельца');
    first.send({ kind: 'link', version: 1, community: 314, peer: 73, epoch: 'owner' });
    assert.equal((await first.receive()).kind, 'ready');
    const notice = await first.receive();
    assert.equal(notice.kind, 'notification');
    connection.destroy();
    await task;
    store.close();
    store = registry(dir);
    const second = await start();
    const recovered = await second.receive();
    assert.deepEqual(recovered, notice);
    second.send({ kind: 'ack', epoch: 'owner', id: notice.id, ok: true });
    second.send(req);
    assert.equal((await second.receive()).kind, 'unconfirmed');
    assert.equal(requests.length, 1);
    second.send({ ...req, cmid: 3, id: 'vk:314:73:3', thread: reply.thread, project: undefined });
    assert.equal((await second.receive()).thread, reply.thread);
    assert.equal(requests.length, 2);
    assert.equal(store.notices().length, 0);
    second.send({ kind: 'link', version: 2, community: 314, peer: 73, epoch: 'owner' });
    await task;
  },
);
