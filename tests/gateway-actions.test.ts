import { photoResponse, photoAttachment, testPhotoBytes } from './helpers/vk-photos';
import { sourceReferences } from '../src/gateway/attachments';
import { expect, test } from 'vitest';
import type { ChatAction, ChatChoice, ConnectionScope } from '../src/contracts/index';
import { gatewayStand, wait } from './helpers/gateway-stand';
import { pollMessage } from './helpers/vk-poll-pages';
import { vkRecord } from '../src/channels/vk/normalize';

async function actionsStand(editOnly = false, onSend?: (message: Record<string, unknown>) => void) {
  const peer = 2000000041;
  const messages = new Map<number, Record<string, unknown>>();
  messages.set(10, {
    peer_id: peer,
    conversation_message_id: 10,
    from_id: 41,
    text: 'обсудим',
    attachments: [],
  });
  let cmid = 10,
    lose = false,
    history = true,
    pin: number | undefined,
    canPin = true;
  const stand = await gatewayStand({
    actions: editOnly
      ? ['edit']
      : ['buttons', 'edit', 'reaction', 'pin', 'sticker', 'map', 'mixedAttachments'],
    async request(method, params) {
      if (method === 'messages.getHistory') return { items: history ? [...messages.values()] : [] };
      if (method === 'messages.getByConversationMessageId')
        return { items: [messages.get(Number(params.conversation_message_ids))].filter(Boolean) };
      if (method === 'messages.getConversationMembers')
        return { items: [{ member_id: 41, is_admin: true }] };
      if (method === 'messages.getConversationsById')
        return {
          items: [
            {
              peer: { id: peer },
              can_write: { allowed: true },
              chat_settings: {
                state: 'in',
                acl: { can_change_pin: canPin },
                pinned_messages_count: pin ? 1 : 0,
                ...(pin && { pinned_message: messages.get(pin) }),
              },
            },
          ],
        };
      if (method === 'messages.pin') {
        pin = Number(params.cmid);
        return 1;
      }
      if (method === 'messages.sendReaction' || method === 'messages.deleteReaction') {
        messages.get(Number(params.cmid))!.reaction_id = Number(params.reaction_id ?? 0);
        return 1;
      }
      if (method === 'messages.getMessagesReactions')
        return { items: [{ cmid: 10, counters: [{ count: 3, user_ids: [41, 42, 43] }] }] };
      if (method === 'messages.edit') {
        const row = messages.get(Number(params.cmid))!;
        row.text = params.message;
        row.keyboard = params.keyboard;
        if (lose) throw Error('timeout');
        return 1;
      }
      if (method !== 'messages.send') throw Error('method');
      const row = {
        peer_id: peer,
        conversation_message_id: ++cmid,
        from_id: -314,
        random_id: params.random_id,
        out: 1,
        text: params.message ?? '',
        keyboard: params.keyboard,
        ...(params.sticker_id && {
          attachments: [{ type: 'sticker', sticker: { sticker_id: params.sticker_id } }],
        }),
        ...(params.lat !== undefined && {
          geo: { coordinates: { latitude: params.lat, longitude: params.long } },
        }),
        ...(params.forward && { reply_message: { conversation_message_id: 10 } }),
      };
      messages.set(cmid, row);
      onSend?.(row);
      if (lose) throw Error('timeout');
      return [row];
    },
  });
  const scope = { chatId: 'vk:' + peer, generation: 1 } as ConnectionScope;
  const bot = await stand.startBot();
  const evt = pollMessage(peer, 10, 'обсудим', 41);
  stand.feed.add({
    ...evt,
    object: { ...evt.object, client_info: { inline_keyboard: true, button_actions: ['callback'] } },
  });
  await wait(() => stand.seen.length === 1);
  const events: ChatChoice[] = [];
  bot.onAction(async (choice) => {
    events.push(choice);
  });
  const click = (id: number, index: number, event: string, user = 41) => {
    const keyboard = JSON.parse(String(messages.get(id)?.keyboard));
    const payload = JSON.parse(keyboard.buttons.flat()[index - 1].action.payload);
    return {
      type: 'message_event',
      group_id: 314,
      object: {
        user_id: user,
        peer_id: peer,
        conversation_message_id: id,
        event_id: event,
        payload,
      },
    };
  };
  const publish: ChatAction = {
    id: 'poll-1',
    purpose: 'poll',
    kind: 'publish',
    target: '10',
    text: 'Вопрос?',
    userId: 'vk:41',
    choice: { version: 1, labels: ['Раз', 'Два', 'Три'] },
  };
  const perform = (action: ChatAction) => bot.actions.perform(scope, action, () => true);
  return {
    stand,
    scope,
    events,
    click,
    publish,
    perform,
    messages,
    bot,
    loss(v: boolean, h: boolean) {
      lose = v;
      history = h;
    },
    pinMessage(id?: number) {
      pin = id;
    },
    setPin(v: boolean) {
      canPin = v;
    },
  };
}

test('по списку фото шлюз выдаёт запрошенные миниатюру и оригинал разными вложениями', async () => {
  const target = 2000000041;
  const preview = photoAttachment(12);
  const second = photoAttachment(13);
  const original = { width: 1, height: 1, url: 'https://sun8.userapi.com/original.png' };
  const seen: string[] = [];
  let received: Record<string, unknown> | undefined;
  let showOriginal = true;
  const stand = await gatewayStand({
    actions: ['mixedAttachments'],
    media: async (url) => {
      seen.push(String(url));
      if (String(url) === original.url) return photoResponse(1);
      if (String(url) === preview.photo.sizes[0]!.url) return photoResponse();
      throw Error('лишняя загрузка');
    },
    uploads: {
      async uploadReplyPhoto(peer, photo) {
        expect(peer).toBe(target);
        expect(photo.base64).toBe(testPhotoBytes[0]);
        return 'photo-314_22';
      },
      async uploadBridgeDocument(peer, file) {
        expect(peer).toBe(target);
        expect(file.name).toBe('photo.png');
        expect(Buffer.from(file.bytes).toString('base64')).toBe(testPhotoBytes[1]);
        return 'doc-314_31';
      },
    },
    async request(method, params) {
      if (method === 'messages.getByConversationMessageId') {
        if (Number(params.conversation_message_ids) === 42) return { items: [received] };
        return {
          items: [
            {
              peer_id: target,
              conversation_message_id: 10,
              text: 'Файлы',
              from_id: 42,
              attachments: [
                preview,
                {
                  type: 'photo',
                  photo: { ...second.photo, ...(showOriginal && { orig_photo: original }) },
                },
              ],
            },
          ],
        };
      }
      if (method !== 'messages.send') throw Error('unexpected');
      expect(params.attachment).toBe('photo-314_22,doc-314_31');
      received = {
        peer_id: target,
        conversation_message_id: 42,
        from_id: -314,
        out: 1,
        text: params.message,
        random_id: params.random_id,
        reply_message: { conversation_message_id: 10 },
        attachments: [
          { type: 'photo', photo: { owner_id: -314, id: 22 } },
          { type: 'doc', doc: { owner_id: -314, id: 31 } },
        ],
      };
      return [received];
    },
  });
  try {
    const bot = await stand.startBot();
    const scope = { chatId: 'vk:' + target, generation: 1 } as ConnectionScope;
    const photo = {
      kind: 'photo',
      messageId: '10',
      position: 2,
      reference: '42:13',
      format: 'original_document',
    } as const;
    const action: ChatAction = {
      id: 'show',
      kind: 'publish',
      target: '10',
      purpose: 'reply',
      text: 'Материалы',
      attachments: [{ ...photo, reference: '42:12', position: 1, format: 'thumbnail' }, photo],
    };
    expect((await bot.actions.perform(scope, action, () => true)).status).toBe('confirmed');
    expect((await bot.actions.perform(scope, action, () => true)).status).toBe('confirmed');
    showOriginal = false;
    const missing = { ...action, id: 'missing', attachments: [photo] };
    expect((await bot.actions.perform(scope, missing, () => true)).status).toBe('rejected');
    expect(seen).toEqual([preview.photo.sizes[0]!.url, original.url]);
    expect(stand.sent.filter((e) => e.method === 'messages.send')).toHaveLength(1);
  } finally {
    await stand.close();
  }
});
test('исходные вложения проверяются по типу, месту и реальному содержимому', async () => {
  const media = async () => new Response('текст');
  const guard = { signal: new AbortController().signal, isCurrent: () => true };
  const doc = {
    id: 11,
    owner_id: 41,
    title: 'документ',
    ext: 'txt',
    size: 10,
    url: 'https://docs.userapi.com/file',
  };
  const video = { id: 14, owner_id: 41, can_view: 1 };
  const requested = [
    { messageId: '10', reference: '41:11', position: 1, kind: 'doc' },
    { messageId: '10', reference: '41:14', position: 2, kind: 'video' },
  ] as const;
  const read = async () => ({
    attachments: [
      { type: 'doc', doc },
      { type: 'video', video },
    ],
  });
  expect(await sourceReferences(requested, guard, read, media)).toEqual(['doc41_11', 'video41_14']);
  await expect(
    sourceReferences([requested[0], requested[0]], guard, read, media),
  ).rejects.toThrow();
  await expect(
    sourceReferences([{ ...requested[0], position: 2 }], guard, read, media),
  ).rejects.toThrow();
  await expect(
    sourceReferences([{ ...requested[0], reference: '90:11' }], guard, read, media),
  ).rejects.toThrow();
  await expect(
    sourceReferences(requested, guard, read, async () => new Response('иной тип')),
  ).rejects.toThrow();
  doc.ext = 'pdf';
  await expect(sourceReferences(requested, guard, read, media)).rejects.toThrow();
  doc.ext = 'txt';
  video.can_view = 0;
  await expect(sourceReferences(requested, guard, read, media)).rejects.toThrow();
  doc.url = 'https://private.invalid/file';
  await expect(sourceReferences(requested, guard, read, media)).rejects.toThrow();
});
test('обычный ответ нельзя править в закрепе даже при выключенном управлении закрепом', async () => {
  const f = await actionsStand(true);
  try {
    const reply: ChatAction = {
      id: 'reply',
      purpose: 'reply',
      kind: 'publish',
      target: '10',
      text: 'В 9',
    };
    expect(await f.perform(reply)).toMatchObject({ status: 'confirmed', messageId: '11' });
    const edit: ChatAction = {
      id: 'edit',
      purpose: 'reply',
      kind: 'edit',
      target: '11',
      version: 1,
      text: 'В 10',
    };
    f.pinMessage(11);
    expect((await f.perform(edit)).status).toBe('rejected');
    f.pinMessage(999);
    expect((await f.perform(edit)).status).toBe('rejected');
    expect(f.stand.sent.some((s) => s.method === 'messages.edit')).toBe(false);
    f.pinMessage();
    expect((await f.perform(edit)).status).toBe('confirmed');
  } finally {
    await f.stand.close();
  }
});

test('события 1 → 3 → 1, повтор первого и подделка не попадают в обычный вход', async () => {
  const f = await actionsStand();
  try {
    expect(await f.perform(f.publish)).toEqual({
      status: 'confirmed',
      messageId: '11',
      version: 1,
    });
    const first = f.click(11, 1, 'a');
    f.stand.feed.add(
      first,
      f.click(11, 3, 'b'),
      f.click(11, 1, 'c'),
      first,
      { ...first, object: { ...first.object, event_id: 'd', conversation_message_id: 12 } },
      { ...first, object: { ...first.object, event_id: 'e', payload: { key: 'чужой' } } },
    );
    await wait(() => f.events.length === 3);
    expect(f.events.map((e) => [e.index, e.sequence])).toEqual([
      [1, 1],
      [3, 2],
      [1, 3],
    ]);
    expect(f.stand.seen).toEqual(['обсудим']);
    const edit: ChatAction = {
      ...f.publish,
      id: 'edit',
      kind: 'edit',
      version: 1,
      target: '11',
      text: 'Счёт',
    };
    expect(await f.perform(edit)).toEqual({ status: 'confirmed', messageId: '11', version: 2 });
    expect(f.click(11, 1, 'a')).toEqual(first);
    expect((await f.perform({ ...edit, id: 'late' })).status).toBe('rejected');
    expect((await f.perform({ ...edit, id: 'wrong', purpose: 'pin', version: 2 })).status).toBe(
      'rejected',
    );
    expect(
      (
        await f.perform({
          ...edit,
          id: 'next',
          version: 2,
          choice: { version: 2, labels: ['Да', 'Нет'] },
        })
      ).status,
    ).toBe('confirmed');
    f.stand.feed.add(
      { ...first, object: { ...first.object, event_id: 'old' } },
      f.click(11, 2, 'new'),
    );
    await wait(() => f.events.length === 4);
    expect(f.events.at(-1)).toMatchObject({ index: 2, version: 2 });
  } finally {
    await f.stand.close();
  }
});
test('кнопка карточки привязана к большому ID участника и текущей беседе', async () => {
  const f = await actionsStand();
  try {
    const user = 10_000_000_042;
    const choice = { version: 1, userId: `vk:${user}` as const, labels: ['Да', 'Нет'] };
    for (const userId of ['vk:0', 'vk:-17', 'vk:041', 'vk:9007199254740993', 'tg:41'] as const)
      expect(
        (await f.perform({ ...f.publish, purpose: 'card', choice: { ...choice, userId } })).status,
      ).toBe('rejected');
    expect((await f.perform({ ...f.publish, purpose: 'card', choice })).status).toBe('confirmed');
    const click = f.click(11, 2, 'author', user);
    f.stand.feed.add(
      f.click(11, 1, 'stranger', 42),
      click,
      click,
      pollMessage(f.stand.group, 22, 'после кнопки', 41),
    );
    await wait(() => f.stand.seen.length === 2);
    expect(f.events).toMatchObject([
      { chatId: f.scope.chatId, purpose: 'card', userId: choice.userId, index: 2 },
    ]);
    expect(f.stand.sent.filter((event) => event.method === 'messages.send')).toHaveLength(1);
  } finally {
    await f.stand.close();
  }
});

test('кнопка имеет адресата, срок и поколение, старое нажатие не открывает соседний вопрос', async () => {
  const f = await actionsStand();
  try {
    const choice = { version: 1, userId: 'vk:41' as const, labels: ['Да', 'Нет'] };
    expect((await f.perform({ ...f.publish, purpose: 'card', choice })).status).toBe('confirmed');
    expect(
      (
        await f.perform({
          ...f.publish,
          id: 'expired',
          choice: { ...choice, expiresAt: Date.now() - 1 },
        })
      ).status,
    ).toBe('rejected');
    expect((await f.perform({ ...f.publish, id: 'unknown', userId: 'vk:99' })).status).toBe(
      'rejected',
    );
    f.stand.feed.add(f.click(11, 1, 'stranger', 42), f.click(11, 2, 'author'));
    await wait(() => f.events.length === 1);
    expect(f.events[0]).toMatchObject({ purpose: 'card', userId: 'vk:41', index: 2 });
    f.stand.change({ ready: true, chats: [{ peer: f.stand.group, allowed: true, generation: 2 }] });
    f.stand.feed.add(f.click(11, 1, 'expired'), pollMessage(f.stand.group, 20, '2', 41));
    await wait(() => f.stand.seen.length === 2);
    expect(f.events).toHaveLength(1);
  } finally {
    await f.stand.close();
  }
});
test('после потери квитанции и перезапуска повтор сверяет только исходную публикацию', async () => {
  const f = await actionsStand();
  try {
    f.loss(true, false);
    expect((await f.perform(f.publish)).status).toBe('unknown');
    await f.stand.stopGateway();
    await f.stand.start();
    await wait(() => f.stand.connected());
    f.loss(false, true);
    expect((await f.perform({ ...f.publish, text: 'подмена' })).status).toBe('rejected');
    expect(await f.perform(f.publish)).toEqual({
      status: 'confirmed',
      messageId: '11',
      version: 1,
    });
    expect(await f.perform(f.publish)).toMatchObject({ messageId: '11' });
    expect(f.stand.sent.filter((s) => s.method === 'messages.send')).toHaveLength(1);
    expect(vkRecord(f.messages.get(11))?.text).toBe('Вопрос?');
  } finally {
    await f.stand.close();
  }
});

test('изменение закрепа требует неизменную цель и право сообщества, реакция не выдаёт людей', async () => {
  const f = await actionsStand();
  try {
    const info = await f.perform({
      id: 'inspect',
      kind: 'inspect',
      purpose: 'pin',
      target: '10',
      userId: 'vk:41',
    });
    expect(info).toMatchObject({ admin: true, pinned: null, canPin: true });
    const pin: ChatAction = {
      id: 'pin',
      kind: 'pin',
      target: '10',
      purpose: 'pin',
      targetHash: info.targetHash!,
      previous: null,
    };
    f.setPin(false);
    expect((await f.perform(pin)).status).toBe('rejected');
    f.setPin(true);
    expect((await f.perform({ ...pin, targetHash: 'fake' })).status).toBe('rejected');
    expect((await f.perform(pin)).status).toBe('confirmed');
    expect((await f.perform(pin)).status).toBe('confirmed');
    expect((await f.perform({ ...pin, kind: 'unpin' })).status).toBe('rejected');
    expect(f.stand.sent.filter((s) => s.method === 'messages.pin')).toHaveLength(1);
    const react: ChatAction = {
      id: 'react',
      kind: 'react',
      target: '10',
      purpose: 'reply',
      reaction: 2,
    };
    expect((await f.perform({ ...react, id: 'delete', reaction: 0 })).status).toBe('rejected');
    expect((await f.perform(react)).status).toBe('confirmed');
    expect(
      await f.perform({ id: 'inspect', kind: 'inspect', target: '10', purpose: 'reply' }),
    ).toEqual({ status: 'confirmed', reactions: 3 });
    expect((await f.perform({ ...react, id: 'delete', reaction: 0 })).status).toBe('confirmed');
  } finally {
    await f.stand.close();
  }
});
test('сверка неизвестной операции не отправляет новую, чужое сообщение нельзя подменить', async () => {
  const f = await actionsStand();
  try {
    expect((await f.perform({ ...f.publish, reconcileOnly: true })).status).toBe('rejected');
    expect((await f.perform({ ...f.publish, kind: 'edit', version: 1 })).status).toBe('rejected');
    expect(f.stand.sent).toHaveLength(0);
    expect((await f.perform(f.publish)).status).toBe('confirmed');
    f.messages.get(11)!.from_id = -315;
    expect(
      (await f.perform({ ...f.publish, id: 'edit', target: '11', kind: 'edit', version: 1 }))
        .status,
    ).toBe('rejected');
    expect(f.stand.sent.some((s) => s.method === 'messages.edit')).toBe(false);
  } finally {
    await f.stand.close();
  }
});

test.each(['keyboard', 'sticker', 'geo', 'reply'] as const)(
  'квитанция не подтверждает изменённое поле %s. После сверки повторно не отправляем',
  async (mode) => {
    let original: Record<string, unknown> | undefined;
    const f = await actionsStand(false, (message) => {
      original = { ...message };
      if (mode === 'keyboard')
        message.keyboard = String(message.keyboard).replace('Раз', 'Подмена');
      if (mode === 'sticker')
        message.attachments = [{ type: 'sticker', sticker: { sticker_id: 43 } }];
      if (mode === 'geo') message.geo = { coordinates: { latitude: 43, longitude: 31 } };
      if (mode === 'reply') message.reply_message = { conversation_message_id: 99 };
    });
    try {
      const card = { id: 'action', purpose: 'reply', target: '10' } as const;
      const action: ChatAction =
        mode === 'sticker'
          ? { ...card, kind: 'sticker', sticker: 42 }
          : mode === 'geo'
            ? { ...card, kind: 'publish', latitude: 43, longitude: 32, text: 'Адрес' }
            : f.publish;
      expect(await f.perform(action)).toEqual({ status: 'unknown' });
      expect(await f.perform({ ...action, reconcileOnly: true })).toEqual({ status: 'unknown' });
      expect(original).toBeDefined();
      f.messages.set(11, original!);
      expect(await f.perform({ ...action, reconcileOnly: true })).toMatchObject({
        status: 'confirmed',
        messageId: '11',
      });
      expect(f.stand.sent.filter((s) => s.method === 'messages.send')).toHaveLength(1);
    } finally {
      await f.stand.close();
    }
  },
);
