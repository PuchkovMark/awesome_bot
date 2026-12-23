import { expect, test } from 'vitest';
import type { ChatAction, ConnectionScope } from '../src/contracts/index';
import { gatewayStand } from './helpers/gateway-stand';

async function stand(peer: number, edit = true) {
  const user = 41;
  const original = {
    peer_id: peer,
    conversation_message_id: 10,
    from_id: user,
    text: 'Нужен отчёт.',
    date: 1,
  };
  const rows = new Map<number, Record<string, unknown>>([[10, original]]);
  let nextCmid = 11;
  let lose = false,
    hidden = false,
    pinned = false;
  const gateway = await gatewayStand({
    actions: edit ? ['edit'] : [],
    async request(method, args) {
      if (method === 'messages.getByConversationMessageId')
        return { items: [rows.get(Number(args.conversation_message_ids))].filter(Boolean) };
      if (method === 'messages.getHistory') return { items: hidden ? [] : [...rows.values()] };
      if (method === 'messages.getConversationsById')
        return {
          items: [
            {
              peer: { id: peer },
              can_write: { allowed: true },
              chat_settings: {
                state: 'in',
                pinned_messages_count: pinned ? 1 : 0,
                ...(pinned && { pinned_message: rows.get(11) }),
              },
            },
          ],
        };
      if (method === 'messages.send') {
        const row = {
          peer_id: peer,
          conversation_message_id: nextCmid++,
          from_id: -314,
          out: 1,
          random_id: args.random_id,
          text: args.message,
          ...(args.forward && {
            reply_message: rows.get(JSON.parse(String(args.forward)).conversation_message_ids[0]),
          }),
        };
        rows.set(row.conversation_message_id, row);
        if (lose) throw new Error('timeout');
        return [row];
      }
      if (method === 'messages.edit') {
        rows.get(Number(args.cmid))!.text = args.message;
        if (lose) throw new Error('timeout');
        return 1;
      }
      throw Error('unexpected operation');
    },
  });
  gateway.change({ ready: true, chats: [{ peer, generation: 1, allowed: true }] });
  const bot = await gateway.startBot();
  const scope = { chatId: 'vk:' + peer, generation: 1 } as ConnectionScope;
  const perform = (action: ChatAction) => bot.actions.perform(scope, action, () => true);
  const publish: ChatAction = {
    id: 'plan:100:1',
    kind: 'publish',
    purpose: 'plan',
    target: '10',
    userId: 'vk:41',
    text: 'Собираю данные. 0 из 4',
  };
  const update = (version: number): ChatAction => ({
    id: 'plan:100:' + (version + 1),
    kind: 'edit',
    purpose: 'plan',
    target: '11',
    version,
    text: 'Готово ' + version + ' из 4',
  });
  return {
    gateway,
    bot,
    perform,
    publish,
    update,
    rows,
    pin: () => {
      pinned = true;
    },
    lose: (hide = false) => {
      lose = true;
      hidden = hide;
    },
    reveal: () => {
      hidden = false;
    },
  };
}

test.each([41, 2000000041])(
  'один план и четыре правки в диалоге %i, с проверкой версии и назначения',
  async (peer) => {
    const f = await stand(peer);
    try {
      expect(f.bot.supportsPlan(peer)).toBe(true);
      expect((await f.perform({ ...f.publish, userId: 'vk:42' })).status).toBe('rejected');
      expect(await f.perform(f.publish)).toEqual({
        status: 'confirmed',
        messageId: '11',
        version: 1,
      });
      expect(await f.perform(f.publish)).toEqual({
        status: 'confirmed',
        messageId: '11',
        version: 1,
      });
      expect((await f.perform({ ...f.update(1), purpose: 'reply' })).status).toBe('rejected');
      expect((await f.perform({ ...f.update(1), target: '10' })).status).toBe('rejected');
      f.lose();
      for (let i = 1; i <= 4; i++) {
        const check = { ...f.update(i), reconcileOnly: true };
        expect((await f.perform(check)).status).toBe('rejected');
        const receipt = await f.perform(f.update(i));
        expect(receipt).toEqual({
          status: 'confirmed',
          messageId: '11',
          version: i + 1,
        });
        // После потери ответа шлюза Пенёк сверяет только ту же самую правку.
        expect(await f.perform(check)).toEqual(receipt);
        expect((await f.perform({ ...check, text: 'Другой вопрос' })).status).toBe('rejected');
        expect((await f.perform({ ...f.update(i), id: 'plan:100:' + (100 + i) })).status).toBe(
          'rejected',
        );
      }
      expect(f.rows.get(11)?.text).toBe('Готово 4 из 4');
      f.pin();
      expect((await f.perform(f.update(5))).status).toBe('rejected');
      expect(f.gateway.sent.filter(({ method }) => method === 'messages.send')).toHaveLength(1);
      expect(f.gateway.sent.filter(({ method }) => method === 'messages.edit')).toHaveLength(4);
    } finally {
      await f.gateway.close();
    }
  },
);

test('две работы одной беседы не меняют соседний план с той же версией', async () => {
  const f = await stand(2000000041);
  try {
    f.rows.set(20, { ...f.rows.get(10), conversation_message_id: 20 });
    expect((await f.perform(f.publish)).messageId).toBe('11');
    expect((await f.perform({ ...f.publish, id: 'plan:101:1', target: '20' })).messageId).toBe(
      '12',
    );
    const first = f.update(1);
    const second = { ...first, id: 'plan:101:2', target: '12', text: 'Готово 1 из 3' };
    expect((await f.perform({ ...first, target: '12' })).status).toBe('rejected');
    expect((await f.perform({ ...second, target: '11' })).status).toBe('rejected');
    expect((await f.perform(first)).messageId).toBe('11');
    expect((await f.perform(second)).messageId).toBe('12');
    expect(f.rows.get(11)?.text).toBe(first.text);
    expect(f.rows.get(12)?.text).toBe(second.text);
    expect(f.gateway.sent.filter(({ method }) => method === 'messages.edit')).toHaveLength(2);
  } finally {
    await f.gateway.close();
  }
});

test('потеря квитанции плана разрешает только сверку и не выдаёт право менять чужую редакцию', async () => {
  const f = await stand(2000000041);
  try {
    f.lose(true);
    expect((await f.perform(f.publish)).status).toBe('unknown');
    f.reveal();
    expect((await f.perform({ ...f.publish, reconcileOnly: true })).status).toBe('confirmed');
    f.rows.get(11)!.text = 'Посторонняя правка.';
    expect((await f.perform(f.update(1))).status).toBe('rejected');
    expect(f.gateway.sent.filter(({ method }) => method === 'messages.send')).toHaveLength(1);
    expect(f.gateway.sent.filter(({ method }) => method === 'messages.edit')).toHaveLength(0);
  } finally {
    await f.gateway.close();
  }
});

test('при отключённой правке шлюз не принимает действия плана в личке', async () => {
  const f = await stand(41, false);
  try {
    expect(f.bot.supportsPlan(41)).toBe(false);
    expect((await f.perform(f.publish)).status).toBe('rejected');
    expect(f.gateway.sent.filter(({ method }) => method === 'messages.send')).toHaveLength(0);
  } finally {
    await f.gateway.close();
  }
});

test('план в личке владельца сохраняет подпись, маршрут ответа и границу привязки', async () => {
  const { ownerFixture } = await import('./helpers/owner-vk-fixture');
  const { openOwnerRouting } = await import('../src/gateway/routing');
  const { openGatewayStore } = await import('../src/gateway/storage');
  const { chatAccess } = await import('../src/gateway/availability');
  const { performAction } = await import('../src/gateway/actions');
  const f = await ownerFixture();
  const { storageFixture } = await import('./helpers/storage-fixture');
  const files = storageFixture();
  const db = openGatewayStore(files.path, 314);
  const stop = new AbortController();
  const gateway = await openOwnerRouting({
    db: db.db,
    community: 314,
    peer: 73,
    signal: stop.signal,
    botReady: () => true,
    api: {
      ...f.api,
      async request(method, args, guard) {
        if (method === 'messages.getConversationsById')
          return { items: [{ peer: { id: 73 }, can_write: { allowed: true } }] };
        if (method === 'messages.edit') {
          const item = f.rows.get(Number(args.cmid))!;
          item.text = String(args.message);
          return 1;
        }
        const result = await f.api.request(method, args, guard);
        if (method === 'messages.send' && args.forward) {
          const target = JSON.parse(String(args.forward)).conversation_message_ids[0];
          f.sent.at(-1)!.reply_message = f.rows.get(target);
        }
        return result;
      },
    },
  });
  try {
    const { store } = gateway;
    const { code } = store.issue();
    store.decide({ text: code, plain: true, peerId: 73, authorId: 73, cmid: 1 }, true);
    store.finish(1, store.link()!.epoch!);
    const source = f.incoming('Пенёк, нужен отчёт.');
    const routed = await gateway.route(source);
    expect(routed?.ownerRouted).toBe(true);
    const access = chatAccess(db.db);
    access.update([{ peer: 73, generation: 1, allowed: true }]);
    const action = (value: ChatAction) =>
      performAction(
        db.db,
        gateway.botApi,
        access,
        { call: async () => true, close() {}, closed: Promise.resolve() },
        ['edit'],
        { target: 73, generation: 1, verify: 'v'.repeat(36), action: value },
        stop.signal,
        undefined,
        undefined,
        store,
      );
    const initial = await action({
      id: 'plan:100:1',
      kind: 'publish',
      purpose: 'plan',
      target: String(source.cmid),
      userId: 'vk:73',
      text: 'План · 0 из 4',
    });
    expect(initial.status).toBe('confirmed');
    const posted = f.sent[0]!;
    expect(posted.text).toBe('[Пенёк] План · 0 из 4');
    const edit = (version: number): ChatAction => ({
      id: 'plan:100:' + (version + 1),
      kind: 'edit',
      purpose: 'plan',
      target: String(posted.conversation_message_id),
      version,
      text: 'План · ' + version + ' из 4',
    });
    for (let n = 1; n <= 4; n++) {
      expect(await action(edit(n))).toEqual({
        status: 'confirmed',
        version: n + 1,
        messageId: initial.messageId,
      });
      expect(posted.text).toBe('[Пенёк] План · ' + n + ' из 4');
    }
    const reply = await gateway.route(f.incoming('Уточни второй пункт.', posted));
    expect(reply?.reply?.cmid).toBe(posted.conversation_message_id);
    expect(reply?.ownerRouted).toBe(true);
    expect(f.sent).toHaveLength(1);
    posted.text = 'План · 4 из 4';
    await expect(action(edit(5))).rejects.toThrow();
    posted.text = '[Пенёк] План · 4 из 4';
    gateway.operator.detach();
    await expect(action(edit(5))).rejects.toThrow();
    expect(posted.text).toBe('[Пенёк] План · 4 из 4');
  } finally {
    stop.abort();
    await gateway.close();
    db.close();
    files.cleanup();
    await f.close();
  }
});
