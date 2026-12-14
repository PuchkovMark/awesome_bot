import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { privateBridgeStore } from '../src/storage/vk-private-bridge';
import { fixture, mention, peer, until } from './helpers/application-response-fixture';
import { storageFixture } from './helpers/storage-fixture';
import { pollMessage, vkPollPages } from './helpers/vk-poll-pages';
import { directRoute } from './helpers/owner-vk-fixture';

function link(app: Awaited<ReturnType<typeof fixture>>) {
  const store = privateBridgeStore(app.storage, 314, 73);
  directRoute(store, true, {
    peerId: 73,
    authorId: 73,
    cmid: 1,
    timestamp: 1000,
    text: store.issue().code,
    reply: undefined,
    attachments: [],
    isMentioned: false,
  });
  const epoch = store.link()!.epoch!;
  store.finish(1, epoch);
  return { store, epoch };
}

test('один Long Poll, смешанная страница и настоящий Unix-сокет Codex. Пока задача выполняется, групповой ответ проходит', async () => {
  const files = storageFixture(),
    feed = vkPollPages();
  const socketPath = join(files.directory, 'codex.sock');
  const app = await fixture({
    files,
    codexSocket: socketPath,
    transport: feed.transport,
    bindService: () => () => {},
  });
  const { store, epoch } = link(app);
  const socket = createConnection(socketPath);
  const received: Record<string, unknown>[] = [];
  const lines = createInterface({ input: socket });
  lines.on('line', (line) => received.push(JSON.parse(line)));
  const send = (payload: Record<string, unknown>) =>
    socket.write(JSON.stringify({ epoch, ...payload }) + '\n');
  const requests = () => received.filter((r) => r.kind === 'request');
  try {
    await until(() => expect(received[0]).toEqual({ kind: 'link', epoch }));
    send({ kind: 'ready', projects: ['Кабинет'] });
    send({
      kind: 'notification',
      id: 'n1',
      thread: 'AA',
      question: 'Q1',
      title: 'Кабинет',
      text: 'маркерзадачи',
    });
    await until(() => expect(received).toContainEqual({ kind: 'ack', id: 'n1', epoch, ok: true }));
    const notification = app.sends.find((m) => m.text === '[Codex · Кабинет] маркерзадачи')!;
    const reply = pollMessage(73, 701, 'маркерответа', 73);
    Object.assign(reply.object.message, { reply_message: notification });
    feed.add(reply, pollMessage(peer, 702, mention, 73), pollMessage(73, 703, 'маркерличного', 73));
    await until(() => expect(requests()).toHaveLength(1));
    const request = requests()[0]!;
    expect(request).toMatchObject({
      thread: 'AA',
      question: 'Q1',
      text: 'маркерответа',
      cmid: 701,
      community: 314,
      peer: 73,
    });
    await until(() =>
      expect(app.sends.some((m) => m.peer_id === peer && m.text === 'Синтетический ответ')).toBe(
        true,
      ),
    );
    expect(store.owner.get(703)?.step).toBe('offer');
    send({
      kind: 'reply',
      id: request.id,
      thread: 'AA',
      title: 'Кабинет',
      text: 'маркеррезультата',
    });
    await until(() =>
      expect(
        app.sends.some((m) => m.peer_id === 73 && m.text === '[Codex · Кабинет] маркеррезультата'),
      ).toBe(true),
    );
    feed.add(reply, pollMessage(73, 705, 'Кодекс, маркерновой', 73));
    await until(() => expect(requests()).toHaveLength(2));
    expect(requests()[1]).toMatchObject({ project: 'Кабинет', cmid: 705 });
    expect(requests()[1]!.thread).toBeUndefined();
    socket.destroy();
    await until(() =>
      expect(app.sends.some((m) => m.text.includes('Не удалось подтвердить'))).toBe(true),
    );
    feed.add(pollMessage(73, 710, 'Пенёк, обычный вопрос', 73));
    await until(() =>
      expect(app.sends.some((m) => m.text === '[Пенёк] Синтетический ответ')).toBe(true),
    );
    for (const table of [
      'messages',
      'response_traces',
      'routing_diagnostics',
      'vk_owner_routes',
      'vk_owner_parts',
    ])
      expect(JSON.stringify(app.db.prepare('SELECT * FROM ' + table).all())).not.toContain(
        'маркер',
      );
    expect(JSON.stringify(app.complete.mock.calls)).not.toContain('маркер');
  } finally {
    socket.destroy();
    lines.close();
    await app.close();
    files.cleanup();
  }
}, 20000);

test('до подтверждения страницы сохранено предложение, после перезапуска только ответ на него даёт один вход в журнал Пенька', async () => {
  const feed = vkPollPages();
  const app = await fixture({ transport: feed.transport });
  const { store } = link(app);
  try {
    const pending = feed.stopBeforeAcknowledgement();
    const source = pollMessage(73, 801, 'Помоги с отчётом', 73);
    feed.add(source);
    await pending;
    await until(() => expect(app.sends.some((m) => m.text.includes('Взять задачу?'))).toBe(true));
    expect(store.owner.get(801)?.step).toBe('offer');
    const offer = app.sends.find((m) => m.text.includes('Взять задачу?'))!;
    await app.restart(true);
    const count = () =>
      app.db
        .prepare(
          "SELECT COUNT(*) FROM messages WHERE chat_id='vk:73' AND platform_message_id='801'",
        )
        .pluck()
        .get();
    expect(count()).toBe(0);
    const consent = pollMessage(73, offer.conversation_message_id + 1, 'Да', 73);
    Object.assign(consent.object.message, { reply_message: offer });
    feed.add(consent);
    await until(() => expect(count()).toBe(1));
    feed.add(consent, source, pollMessage(peer, 806, mention, 73));
    await until(() =>
      expect(app.sends.some((m) => m.peer_id === peer && m.text === 'Синтетический ответ')).toBe(
        true,
      ),
    );
    expect(count()).toBe(1);
    expect(app.sends.filter((m) => m.text.includes('Взять задачу?'))).toHaveLength(1);
    expect(app.sends.filter((m) => m.text === '[Пенёк] Синтетический ответ')).toHaveLength(1);
  } finally {
    await app.close();
  }
}, 20000);

test('первый вход к Пеньку по ответу на уведомление и продолжение после остановки процесса', async () => {
  const feed = vkPollPages();
  const app = await fixture({ transport: feed.transport });
  const { store, epoch } = link(app);
  try {
    const part = store.owner.reserve(epoch, 'bot:notice', 0, { role: 'bot' })!;
    store.owner.start(epoch, part.send_id);
    store.owner.confirm(epoch, part.send_id, 110);
    const notice = pollMessage(73, 110, '[Пенёк] Отчёт', -314);
    Object.assign(notice.object.message, { out: 1 });
    const question = pollMessage(73, 111, 'Расскажи подробнее', 73);
    Object.assign(question.object.message, { reply_message: notice.object.message });
    feed.add(notice, question);
    const count = () =>
      app.sends.filter((m) => m.peer_id === 73 && m.text === '[Пенёк] Синтетический ответ').length;
    await until(() => expect(count()).toBe(1));
    await app.restart(true);
    feed.add(pollMessage(73, 120, 'Пенёк, продолжим', 73));
    await until(() => expect(count()).toBe(2));
  } finally {
    await app.close();
  }
}, 20000);
