import { expect, test, vi } from 'vitest';
import Driver from 'better-sqlite3';
import { openStorage } from '../src/storage/index';
import { privateBridgeStore } from '../src/storage/vk-private-bridge';
import { parseBridgeReply, vkPrivateMessages } from '../src/channels/vk/private-bridge';
import { parseVkIncoming, type VkIncoming } from '../src/channels/vk/normalize';
import { createVkApi } from '../src/channels/vk/api';
import { directRoute } from './helpers/owner-vk-fixture';
import { storageFixture } from './helpers/storage-fixture';
function message(cmid: number, text: string, peer = 73): VkIncoming {
  return {
    authorId: 73,
    peerId: peer,
    cmid,
    timestamp: 1000,
    text,
    attachments: [],
    isMentioned: false,
    reply: undefined,
  };
}
test('привязка, выходы из строя, повтор страниц и изоляция журналов при перезапуске', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  try {
    let s = privateBridgeStore(storage, 314, 73);
    const route = (cmid: number, text: string, ready: boolean) =>
      directRoute(s, ready, message(cmid, text));
    const first = s.issue();
    const code = s.issue().code;
    expect(route(1, first.code, true)).toBeUndefined();
    expect(s.link()?.epoch).toBeNull();
    const other = { ...message(2, code, 51), authorId: 51 };
    expect(directRoute(s, true, other)).toBeUndefined();
    expect(route(3, code, true)).toBeUndefined();
    const link = s.link()!.epoch;
    expect(link).toBeTruthy();
    expect(s.next()?.route).toBe('pair');
    s.finish(3, link!);
    expect(route(4, code, true)).toBeUndefined();
    expect(s.receipt(4)).toMatchObject({ state: 'cancelled' });
    for (let i = 0; i < 3; i++) {
      const n = 10 + i * 10;
      expect(route(n, 'личный секрет 119', true)).toBeUndefined();
      expect(route(n + 1, 'вопрос при сбое', false)).toBeUndefined();
      expect(s.owner.get(n + 1)?.step).toBe('offer');
      expect(route(n + 2, 'Пенёк, /Показать расход', false)?.cmid).toBe(n + 2);
      expect(route(n, 'личный секрет 119', false)).toBeUndefined();
      expect(route(n + 1, 'вопрос при сбое', true)).toBeUndefined();
      expect(route(n + 2, 'Пенёк, /Показать расход', true)?.cmid).toBe(n + 2);
      expect(s.next()?.cmid).toBe(n);
      s.finish(n, link!);
    }
    expect(route(45, 'давний запрос', true)).toBeUndefined();
    const delivery = s.part(45, 0);
    s.delivered(45, 0, 46);
    await storage.close();
    storage = await openStorage(files.path);
    s = privateBridgeStore(storage, 314, 73);
    expect(s.next()?.cmid).toBe(45);
    expect(s.part(45, 0).send_id).toBe(delivery.send_id);
    expect(
      directRoute(s, false, {
        ...message(47, 'вопрос'),
        reply: { cmid: 46, authorId: -314, date: 1000, text: 'личный секрет' },
      })?.reply,
    ).toBeUndefined();
    expect(directRoute(s, true, message(3, '/Показать расход', 2_000_000_004))?.text).toBe(
      '/Показать расход',
    );
    s.detach();
    expect(s.next()).toBeUndefined();
    expect(route(45, 'давний запрос', false)).toBeUndefined();
    expect(route(50, '/Показать расход', true)?.cmid).toBe(50);
    const late = s.issue();
    vi.spyOn(Date, 'now').mockReturnValue(late.expiresAt);
    route(51, late.code, true);
    expect(s.link()?.epoch).toBeNull();
    const db = new Driver(files.path, { readonly: true });
    try {
      for (const t of ['vk_private_routes', 'vk_private_links', 'vk_private_deliveries'])
        expect(JSON.stringify(db.prepare('SELECT * FROM ' + t).all())).not.toMatch(
          /секрет|давний запрос|Показать расход|OC-/u,
        );
    } finally {
      db.close();
    }
  } finally {
    vi.restoreAllMocks();
    await storage.close();
    files.cleanup();
  }
});
test('вложения, служебный код, ответ и проверка адресата', async () => {
  const storage = await openStorage(':memory:');
  try {
    const store = privateBridgeStore(storage, 314, 73);
    directRoute(store, true, message(1, store.issue().code));
    const pair = store.next()!;
    const sent: Record<string, string | number>[] = [];
    const text = 'моё вложение';
    const request = vi.fn(async (method: string, params: Record<string, string | number>) => {
      if (method === 'messages.getByConversationMessageId')
        return {
          items: [
            {
              peer_id: 73,
              from_id: 73,
              conversation_message_id: 2,
              date: 42,
              text,
              attachments: [{ type: 'sticker' }],
            },
          ],
        };
      if (method === 'messages.send') {
        sent.push(params);
        return [{ peer_id: 73, conversation_message_id: 99 }];
      }
      throw Error(method);
    });
    const messages = vkPrivateMessages(createVkApi(314, request), 314, 73);
    const guard = { signal: new AbortController().signal, isCurrent: () => true };
    expect(await messages.input(pair, store, guard)).toEqual({ kind: 'pair' });
    store.finish(1, pair.epoch);
    directRoute(store, true, {
      ...message(2, text),
      timestamp: 42000,
      attachments: [{ kind: 'sticker' }],
    });
    const row = store.next()!;
    expect(await messages.input(row, store, guard)).toMatchObject({
      kind: 'message',
      text,
      notes: ['Вложение 1 (sticker) недоступно.'],
    });
    expect(parseBridgeReply({ text: 'да', files: [], peer: 25 })).toBeUndefined();
    await messages.publish(row, { text: 'мой ответ', files: [] }, store, guard);
    await messages.publish(row, { text: 'мой ответ', files: [] }, store, guard);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.peer_ids).toBe('73');
    expect(
      parseVkIncoming(
        {
          type: 'message_new',
          group_id: 314,
          object: {
            message: {
              peer_id: 73,
              from_id: -314,
              out: 1,
              conversation_message_id: 99,
              text: 'мой ответ',
              date: 43,
            },
          },
        },
        314,
      ).kind,
    ).toBe('ignored');
  } finally {
    await storage.close();
  }
});

import { request, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { fixture, until, peer, mention } from './helpers/application-response-fixture';
import { pollMessage, vkPollPages } from './helpers/vk-poll-pages';
import type { ServiceHandler } from '../src/contracts/bot-service';

test('реальный вход приложения направляет личку до журнала, не задерживает следующую страницу и требует согласия при обрыве', async () => {
  const files = storageFixture(),
    socketPath = join(files.directory, 'bridge.sock'),
    feed = vkPollPages();
  let rpc: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
  const app = await fixture({
    files,
    privateBridgeSocket: socketPath,
    bindService(fn) {
      rpc = fn;
      return () => {};
    },
    transport: feed.transport,
  });
  let stream: IncomingMessage | undefined;
  async function watch() {
    return new Promise<string>((resolve, reject) => {
      const req = request({ socketPath, path: '/watch', agent: false }, (res) => {
        stream = res;
        res.on('error', () => {});
        res.once('data', (c) => resolve(c.toString().trim()));
      });
      req.on('error', reject);
      req.end();
    });
  }
  function call(id: string, path: string, method = 'GET', data?: unknown) {
    return new Promise<{ item: { epoch: string; cmid: number; text: string } }>(
      (resolve, reject) => {
        const req = request(
          { socketPath, path, method, agent: false, headers: { 'x-bridge': id } },
          (res) => {
            const read = async () => {
              const chunks = [];
              for await (const c of res) chunks.push(c);
              return JSON.parse(Buffer.concat(chunks).toString());
            };
            read().then(resolve, reject);
          },
        );
        req.on('error', reject);
        req.end(data === undefined ? undefined : JSON.stringify(data));
      },
    );
  }
  try {
    const id = await watch();
    const issued = await rpc({ operation: 'operator_link' });
    if (!issued.ok) throw Error('no_code');
    feed.add(pollMessage(73, 701, (issued.value as { code: string }).code, 73));
    await until(() =>
      expect(
        app.db.prepare("SELECT count(*) FROM vk_private_routes WHERE route='pair'").pluck().get(),
      ).toBe(1),
    );
    const pair = (await call(id, '/next')).item;
    await call(id, '/reply/' + pair.epoch + '/701', 'POST', { text: 'Привязка готова', files: [] });
    feed.add(pollMessage(73, 710, 'секрет только для OpenClaw', 73));
    feed.add(pollMessage(peer, 711, mention, 73));
    await until(() =>
      expect(app.sends.some((m) => m.peer_id === peer && m.text === 'Синтетический ответ')).toBe(
        true,
      ),
    );
    expect((await call(id, '/next')).item.text).toBe('секрет только для OpenClaw');
    stream!.destroy();
    await until(async () =>
      expect(await rpc({ operation: 'operator_link_status' })).toMatchObject({
        value: { linked: true, ready: false },
      }),
    );
    feed.add(pollMessage(73, 715, 'Пенёк, /Показать расход', 73));
    await until(() =>
      expect(
        app.sends.some((m) => m.peer_id === 73 && /расход|токен/u.test(m.text.toLowerCase())),
      ).toBe(true),
    );
    feed.add(pollMessage(73, 716, 'Обычный вопрос при выключении', 73));
    await until(() =>
      expect(app.sends.some((m) => m.peer_id === 73 && m.text.includes('Взять задачу?'))).toBe(
        true,
      ),
    );
    expect(
      app.db
        .prepare(
          "SELECT COUNT(*) FROM messages WHERE chat_id='vk:73' AND platform_message_id='716'",
        )
        .pluck()
        .get(),
    ).toBe(0);
    await app.restart(true);
    const again = await watch();
    expect((await call(again, '/next')).item.cmid).toBe(710);
    await call(again, '/reply/' + pair.epoch + '/710', 'POST', {
      text: 'Ответ OpenClaw',
      files: [],
    });
    feed.add(
      pollMessage(73, 710, 'секрет только для OpenClaw', 73),
      pollMessage(73, 720, 'Следующий вопрос в OpenClaw', 73),
    );
    await until(async () => expect((await call(again, '/next')).item?.cmid).toBe(720));
    expect(
      app.db
        .prepare(
          "SELECT COUNT(*) FROM messages WHERE chat_id='vk:73' AND platform_message_id IN ('701','710','720')",
        )
        .pluck()
        .get(),
    ).toBe(0);
    expect(app.sends.filter((m) => m.text === '[OpenClaw] Ответ OpenClaw')).toHaveLength(1);
  } finally {
    stream?.destroy();
    await app.close();
    files.cleanup();
  }
});

import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';

test('корректная остановка, авария процесса и потеря heartbeat запрашивают согласие для новых вопросов до следующего подключения', async () => {
  const files = storageFixture(),
    socketPath = join(files.directory, 'bridge.sock'),
    feed = vkPollPages();
  let rpc: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
  const app = await fixture({
    files,
    privateBridgeSocket: socketPath,
    transport: feed.transport,
    bindService(fn) {
      rpc = fn;
      return () => {};
    },
  });
  const children: ChildProcess[] = [];
  async function connectWorker() {
    const child = spawn(
      process.execPath,
      [
        '-e',
        `
      const http=require('node:http');
      const req=http.get({socketPath:process.argv[1],path:'/watch'},res=>{
        res.once('data',b=>{process.send('ready');});
        res.on('error',()=>{});
      });
      req.on('error',()=>process.exit(1));
      process.on('message',m=>{if(m==='stop'){req.destroy();process.exit(0);}});
    `,
        socketPath,
      ],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
    );
    children.push(child);
    await once(child, 'message');
    return child;
  }
  const status = async (ready: boolean) =>
    until(async () =>
      expect(await rpc({ operation: 'operator_link_status' })).toMatchObject({ value: { ready } }),
    );
  try {
    let child = await connectWorker();
    const code = await rpc({ operation: 'operator_link' });
    if (!code.ok) throw Error('pair');
    feed.add(pollMessage(73, 901, (code.value as { code: string }).code, 73));
    await until(async () =>
      expect(await rpc({ operation: 'operator_link_status' })).toMatchObject({
        value: { linked: true },
      }),
    );
    for (const [i, loss] of ['stop', 'crash', 'heartbeat'].entries()) {
      const n = 1000 + i * 100;
      feed.add(pollMessage(73, n, 'С вопросом к харнесу', 73));
      await until(() =>
        expect(
          app.db.prepare('SELECT route FROM vk_private_routes WHERE cmid=?').pluck().get(n),
        ).toBe('harness'),
      );
      if (loss === 'heartbeat') app.at(5500);
      else {
        const exited = once(child, 'exit');
        if (loss === 'crash') child.kill('SIGKILL');
        else child.send('stop');
        await exited;
      }
      await status(false);
      const start = app.sends.length;
      feed.add(pollMessage(73, n + 1, 'Вопрос при сбое ' + i, 73));
      feed.add(pollMessage(73, n + 2, 'Пенёк, /Показать расход', 73));
      feed.add(pollMessage(peer, n + 3, mention, 73));
      await until(() => {
        const replies = app.sends.slice(start);
        expect(
          replies.filter(
            (m) => m.peer_id === 73 && m.text.startsWith('[Пенёк] OpenClaw сейчас недоступен'),
          ),
        ).toHaveLength(1);
        expect(
          replies.filter((m) => m.peer_id === 73 && /расход|токен/u.test(m.text.toLowerCase())),
        ).toHaveLength(1);
        expect(
          replies.filter((m) => m.peer_id === peer && m.text === 'Синтетический ответ'),
        ).toHaveLength(1);
      });
      child = await connectWorker();
      await status(true);
      feed.add(pollMessage(73, n + 4, 'Харнес снова готов', 73));
      await until(() =>
        expect(
          app.db
            .prepare('SELECT route FROM vk_private_routes WHERE cmid=?')
            .pluck()
            .get(n + 4),
        ).toBe('harness'),
      );
    }
  } finally {
    for (const p of children) if (p.exitCode === null && p.signalCode === null) p.kill();
    await app.close();
    files.cleanup();
  }
}, 30000);
