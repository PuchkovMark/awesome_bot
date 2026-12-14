import { request, type IncomingMessage } from 'node:http';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import Database from 'better-sqlite3';
import { createVkApi } from '../src/channels/vk/api';
import { chatAccess } from '../src/gateway/availability';
import { runGateway } from '../src/gateway/service';
import { openGatewayStore } from '../src/gateway/storage';
import { storageFixture } from './helpers/storage-fixture';
import { pollMessage, vkPollPages } from './helpers/vk-poll-pages';

const group = 2_000_000_041;
const wait = (fn: () => void | Promise<void>) => vi.waitFor(fn, { timeout: 4500, interval: 25 });
type Fields = Record<string, unknown>;

async function http(socketPath: string, path: string, body?: unknown, token?: string) {
  return new Promise<Fields>((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path,
        agent: false,
        method: body ? 'POST' : 'GET',
        headers: { 'x-bridge-version': '1', ...(token && { 'x-bridge': token }) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('error', reject);
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode, ...JSON.parse(Buffer.concat(chunks).toString()) }),
        );
      },
    );
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

async function openClaw(socketPath: string) {
  let stream: IncomingMessage | undefined;
  const id = await new Promise<string>((resolve, reject) => {
    const req = request(
      { socketPath, path: '/watch', agent: false, headers: { 'x-bridge-version': '1' } },
      (res) => {
        stream = res;
        res.on('error', () => {});
        res.once('data', (chunk) => resolve(chunk.toString().trim()));
      },
    );
    req.on('error', reject);
    req.end();
  });
  const pulse = () => http(socketPath, '/pulse', {}, id);
  const timer = setInterval(() => {
    void pulse().catch(() => {});
  }, 700);
  return {
    close() {
      clearInterval(timer);
      stream?.destroy();
    },
    async next() {
      await wait(async () => {
        expect((await pulse()).pending).toBe(true);
      });
      return (await http(socketPath, '/next', undefined, id)).item as Fields;
    },
    pulse,
    answer: (epoch: string, cmid: number, text: string) =>
      http(socketPath, '/reply/' + epoch + '/' + cmid, { text, files: [] }, id),
  };
}

function codex(socketPath: string, epoch: string) {
  const socket = createConnection(socketPath);
  const lines = createInterface({ input: socket });
  const received: Fields[] = [];
  lines.on('line', (line) => received.push(JSON.parse(line)));
  const send = (value: Fields) => socket.write(JSON.stringify({ epoch, ...value }) + '\n');
  return {
    requests: () => received.filter((frame) => frame.kind === 'request'),
    async ready() {
      await wait(() =>
        expect(received[0]).toMatchObject({
          kind: 'link',
          version: 1,
          epoch,
          community: 314,
          peer: 73,
        }),
      );
      send({ kind: 'ready', version: 1, community: 314, peer: 73, projects: ['Кабинет'] });
    },
    notify: async () => {
      send({
        kind: 'notification',
        id: 'note',
        thread: 'threadA',
        question: 'questionA',
        title: 'Кабинет',
        text: 'маркерКодекс',
      });
      await wait(() =>
        expect(received).toContainEqual({ kind: 'ack', epoch, id: 'note', ok: true }),
      );
    },
    send,
    close() {
      socket.destroy();
      lines.close();
    },
  };
}

test('Один приём без Пенька. Смешанная страница, два закрытых канала, ответ и обрыв до фиксации позиции', async () => {
  const files = storageFixture();
  const socket = join(files.directory, 'penek.sock');
  const bridgeSocket = join(files.directory, 'openclaw.sock');
  const operatorSocket = join(files.directory, 'operator.sock');
  const codexSocket = join(files.directory, 'codex.sock');
  const seed = openGatewayStore(files.path, 314);
  seed.checkpoint.acceptPage('0');
  chatAccess(seed.db).update([{ peer: group, generation: 1, allowed: true }]);
  seed.close();

  const feed = vkPollPages();
  const rows = new Map<number, Fields>();
  const sent: Fields[] = [];
  let cmid = 100;
  let broken = false;
  const downloads = vi.fn(
    async (url: Parameters<typeof fetch>[0]) =>
      new Response('Байты документа ' + String(url).split('/').at(-1)),
  );
  const api = createVkApi(314, async (method, args) => {
    if (method === 'messages.getByConversationMessageId')
      return {
        items: String(args.conversation_message_ids)
          .split(',')
          .flatMap((id) => rows.get(Number(id)) ?? []),
      };
    if (method === 'messages.getHistory') return { items: sent };
    if (method !== 'messages.send') throw Error('unexpected_api');
    const copy = {
      peer_id: Number(args.peer_ids),
      from_id: -314,
      conversation_message_id: ++cmid,
      random_id: args.random_id,
      date: Math.floor(Date.now() / 1000),
      out: 1,
      text: String(args.message),
    };
    rows.set(cmid, copy);
    sent.push(copy);
    if (!broken && copy.text.includes('маркерКодекс')) {
      broken = true;
      throw Error('lost_vk_receipt');
    }
    return [copy];
  });
  const incoming = (text: string, file?: number, reply?: Fields) => {
    const update = pollMessage(73, ++cmid, text, 73);
    if (file)
      Object.assign(update.object.message, {
        attachments: [
          {
            type: 'doc',
            doc: {
              owner_id: 73,
              id: file,
              title: 'Рабочий файл.txt',
              url: 'https://vk.ru/' + file,
            },
          },
        ],
      });
    if (reply) Object.assign(update.object.message, { reply_message: reply });
    rows.set(cmid, update.object.message);
    return update;
  };
  let running = 0,
    maximum = 0;
  const serve = async () => {
    const stop = new AbortController();
    const ready = Promise.withResolvers<void>();
    const task = runGateway(
      {
        database: files.path,
        community: 314,
        owner: 73,
        socket,
        bridgeSocket,
        codexSocket,
        operatorSocket,
        api,
        media: downloads,
        transport: {
          async run(listener, signal) {
            running++;
            maximum = Math.max(maximum, running);
            try {
              await feed.transport.run(listener, signal);
            } finally {
              running--;
            }
          },
        },
        status(connected, bot) {
          if (connected && !bot) ready.resolve();
        },
      },
      stop.signal,
    );
    await Promise.race([ready.promise, task]);
    return async () => {
      stop.abort();
      await task;
    };
  };
  let close = await serve();
  let bridge: Awaited<ReturnType<typeof openClaw>> | undefined;
  let client: ReturnType<typeof codex> | undefined;
  try {
    bridge = await openClaw(bridgeSocket);
    const issued = await http(operatorSocket, '/v1/call', { operation: 'operator_link' });
    const pair = incoming(String((issued.value as Fields).code));
    feed.add(pair);
    const pairing = await bridge.next();
    expect(pairing.kind).toBe('pair');
    const epoch = String(pairing.epoch);
    expect(await bridge.answer(epoch, Number(pairing.cmid), 'Личка подключена')).toMatchObject({
      delivered: true,
    });
    client = codex(codexSocket, epoch);
    await client.ready();
    await client.notify();
    const question = sent.find((m) => String(m.text).includes('маркерКодекс'))!;
    const quoted = pollMessage(group, 22, 'Групповой ответ');
    Object.assign(quoted.object.message, {
      reply_message: pollMessage(group, 21, 'Бот', -314).object.message,
    });
    const personal = incoming('маркерЛички', 41);
    const codexReply = incoming('Продолжай в задаче', undefined, question);
    const page = [
      pollMessage(group, 18, 'Фоновое сообщение'),
      pollMessage(group, 19, '[club314|Пенёк] привет', 73),
      quoted,
      pollMessage(group, 23, 'Пенёк, привет'),
      pollMessage(82, 13, 'Кодекс, чужое сообщение', 82),
      personal,
      codexReply,
    ];
    feed.add(...page);
    const item = await bridge.next();
    expect(item).toMatchObject({
      text: 'маркерЛички',
      epoch,
      files: [{ data: Buffer.from('Байты документа 41').toString('base64') }],
    });
    expect(JSON.stringify(item)).not.toMatch(/маркерКодекс|Продолжай|Групповой|чужое/);
    await wait(() => expect(client!.requests()).toHaveLength(1));
    const command = client.requests()[0]!;
    expect(command).toMatchObject({
      text: 'Продолжай в задаче',
      thread: 'threadA',
      question: 'questionA',
    });
    expect(JSON.stringify(command)).not.toMatch(/маркерЛички|Групповой|чужое/);
    expect(downloads).toHaveBeenCalledTimes(1);
    const downtime = () => sent.filter((row) => row.peer_id !== 73);
    expect(downtime().filter((row) => row.peer_id === group)).toHaveLength(3);
    expect(downtime().filter((row) => row.peer_id === 82)).toHaveLength(1);
    expect(downtime().every((row) => row.text === 'Пенёк недоступен')).toBe(true);
    client.send({
      kind: 'reply',
      id: command.id,
      thread: 'threadA',
      title: 'Кабинет',
      text: 'Ответ на вопрос',
    });
    expect(await bridge.answer(epoch, Number(item.cmid), 'Принято в личке')).toMatchObject({
      delivered: true,
    });
    await wait(() =>
      expect(sent.some((m) => m.text === '[Codex · Кабинет] Ответ на вопрос')).toBe(true),
    );
    expect(sent.some((m) => m.text === '[OpenClaw] Принято в личке')).toBe(true);
    expect(sent.filter((m) => m.text === '[Codex · Кабинет] маркерКодекс')).toHaveLength(1);
    const blocked = incoming('Пенёк, /команда', 43);
    feed.add(...page, blocked);
    await wait(() =>
      expect(sent.some((m) => String(m.text).includes('Пенёк сейчас недоступен'))).toBe(true),
    );
    const offer = sent.find((m) => String(m.text).includes('Пенёк сейчас недоступен'))!;
    expect(offer.text).not.toContain('команда');
    expect((await bridge.pulse()).pending).toBe(false);
    expect(downloads).toHaveBeenCalledTimes(1);
    expect(client.requests()).toHaveLength(1);
    const denied = incoming('Нет', undefined, offer);
    const stopped = feed.stopBeforeAcknowledgement();
    const direct = incoming('Кодекс, начни новую задачу', 42);
    feed.add(denied, direct);
    await wait(() => expect(client!.requests()).toHaveLength(2));
    expect(client.requests()[1]).toMatchObject({
      text: 'Кодекс, начни новую задачу',
      project: 'Кабинет',
      files: [{ data: Buffer.from('Байты документа 42').toString('base64') }],
    });
    expect(downloads).toHaveBeenCalledTimes(2);
    await stopped;
    client.close();
    await wait(() =>
      expect(
        sent.some((m) => String(m.text).includes('Не удалось подтвердить результат Codex')),
      ).toBe(true),
    );
    bridge.close();
    await close();
    close = await serve();
    bridge = await openClaw(bridgeSocket);
    client = codex(codexSocket, epoch);
    await client.ready();
    await client.notify();
    const again = incoming('OpenClaw, следующая задача');
    feed.add(...page, blocked, direct, again);
    expect((await bridge.next()).text).toBe('OpenClaw, следующая задача');
    expect(client.requests()).toHaveLength(0);
    expect(downloads).toHaveBeenCalledTimes(2);
    expect(downtime()).toHaveLength(4);
    expect(sent.filter((m) => String(m.text).includes('Не удалось подтвердить'))).toHaveLength(1);
    expect(sent.filter((m) => m.text === '[Codex · Кабинет] маркерКодекс')).toHaveLength(1);
    expect(maximum).toBe(1);
    const db = new Database(files.path, { readonly: true });
    try {
      expect(
        db.prepare("SELECT name FROM sqlite_schema WHERE name='messages'").get(),
      ).toBeUndefined();
      for (const table of [
        'vk_owner_parts',
        'vk_owner_routes',
        'vk_private_routes',
        'gateway_receipts',
      ]) {
        expect(JSON.stringify(db.prepare('SELECT * FROM ' + table).all())).not.toMatch(
          /маркер|Байты|команда|Продолжай|Кабинет|Рабочий файл/,
        );
      }
    } finally {
      db.close();
    }
  } finally {
    bridge?.close();
    client?.close();
    await close();
    files.cleanup();
  }
}, 20_000);
