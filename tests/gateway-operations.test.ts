import type { ConnectionScope, ChatAction } from '../src/contracts/index';
import { expect, test, vi } from 'vitest';
import { uploadVkDocument } from '../src/channels/vk/document-upload';
import type { VkApiCall } from '../src/channels/vk/api';
import { pollMessage } from './helpers/vk-poll-pages';
import { gatewayStand, wait } from './helpers/gateway-stand';

test('запрещены неизвестный адресат и операция, смена сообщества, чужая цитата и неподтверждённая загрузка', async () => {
  const s = await gatewayStand();
  try {
    const { api } = await s.startBot();
    const send = { peer_ids: String(s.group), message: 'ответ', random_id: 10 };
    await expect(api.getLongPollServer()).rejects.toThrow();
    await expect(api.request('groups.getLongPollServer', { group_id: 314 }, {})).rejects.toThrow();
    for (const patch of [
      { peer_ids: '99' },
      { peer_ids: '41,42' },
      { peer_id: 41 },
      { attachment: 'doc-314_1' },
      { forward: JSON.stringify({ peer_id: 73, conversation_message_ids: [2], is_reply: true }) },
      {
        keyboard: JSON.stringify({
          inline: true,
          buttons: [[{ action: { type: 'callback', payload: '{}', label: 'да' } }]],
        }),
      },
      { access_token: 'secret' },
      { random_id: 0 },
    ])
      await expect(api.request('messages.send', { ...send, ...patch }, {})).rejects.toThrow();
    await expect(
      api.request('messages.setActivity', { peer_id: s.group, group_id: 42, type: 'typing' }, {}),
    ).rejects.toThrow();
    await expect(api.request('messages.send', send, { allow: () => false })).rejects.toThrow();
    expect(s.sent).toEqual([]);
    await api.request('messages.send', send, { allow: () => true });
    expect(s.sent).toEqual([{ method: 'messages.send', params: send }]);
  } finally {
    await s.close();
  }
});
test('после отказа файла шлюз пропускает один полный текст в пределах байтов VK', async () => {
  const s = await gatewayStand();
  try {
    const { api } = await s.startBot();
    const send = { peer_ids: String(s.group), message: 'я'.repeat(2000), random_id: 14 };
    const guard = { allow: () => true, ordinaryReply: 'after_upload_failure' as const };
    await expect(
      api.request('messages.send', send, { ...guard, ordinaryReply: true }),
    ).rejects.toThrow();
    await expect(
      api.request('messages.send', { ...send, message: send.message + 'a' }, guard),
    ).rejects.toThrow();
    await expect(
      api.request('messages.send', send, { ...guard, allow: () => false }),
    ).rejects.toThrow();
    await api.request('messages.send', send, guard);
    expect(s.sent).toEqual([{ method: 'messages.send', params: send }]);
  } finally {
    await s.close();
  }
});
test('штатное личное уведомление не разрешает читать сообщения или закреплённый текст', async () => {
  const s = await gatewayStand({
    async request(method) {
      if (method === 'messages.isMessagesFromGroupAllowed') return { is_allowed: 1 };
      if (method === 'messages.getConversationsById')
        return {
          items: [
            {
              peer: { id: 81 },
              can_write: { allowed: true },
              chat_settings: { state: 'in', pinned_message: { text: 'скрыто' } },
              last_message: { text: 'скрыто' },
            },
          ],
        };
      return [{ peer_id: 81, conversation_message_id: 3 }];
    },
  });
  try {
    const { api } = await s.startBot();
    const guard = { allow: () => true };
    await api.request('messages.isMessagesFromGroupAllowed', { user_id: 81, group_id: 314 }, guard);
    const state = await api.request('messages.getConversationsById', { peer_ids: '81' }, guard);
    expect(JSON.stringify(state)).not.toContain('скрыто');
    await api.request(
      'messages.send',
      { peer_ids: '81', message: 'уведомление', random_id: 12 },
      guard,
    );
    await expect(
      api.request('messages.getHistory', { peer_id: 81, count: 1 }, guard),
    ).rejects.toThrow();
    expect(s.sent).toHaveLength(3);
  } finally {
    await s.close();
  }
});
test('расширение согласуется отдельно и повторно проверяет адрес и разрешение', async () => {
  const s = await gatewayStand({
    actions: ['pin'],
    async request(method, params) {
      if (method === 'messages.getConversationMembers')
        return { items: [{ member_id: 42, is_admin: true }] };
      return {
        items: [
          {
            peer: { id: Number(params.peer_ids) },
            can_write: { allowed: true },
            chat_settings: { state: 'in', acl: { can_change_pin: true }, pinned_messages_count: 0 },
          },
        ],
      };
    },
  });
  try {
    const bot = await s.startBot();
    const scope = { chatId: 'vk:' + s.group, generation: 1 } as ConnectionScope;
    const inspect: ChatAction = { kind: 'inspect', purpose: 'pin', id: 'control', userId: 'vk:42' };
    expect(bot.extensions(s.group)).toEqual(['pin']);
    expect(await bot.actions.perform(scope, inspect, () => true)).toEqual({
      status: 'confirmed',
      admin: true,
      canPin: true,
      pinned: null,
    });
    s.sent.length = 0;
    for (const patch of [
      { kind: 'delete' },
      { method: 'messages.send' },
      { peer_id: 82 },
      { role: 'admin' },
    ])
      expect(
        (await bot.actions.perform(scope, { ...inspect, ...patch } as ChatAction, () => true))
          .status,
      ).toBe('rejected');
    let checks = 0;
    expect((await bot.actions.perform(scope, inspect, () => ++checks === 1)).status).not.toBe(
      'confirmed',
    );
    expect(
      (await bot.actions.perform({ ...scope, generation: 0 }, inspect, () => true)).status,
    ).toBe('rejected');
    expect(s.sent).toHaveLength(0);
  } finally {
    await s.close();
  }
});

test('прочтение требует принятого от шлюза номера, действующего допуска и подтверждения Пенька', async () => {
  const s = await gatewayStand({ request: async () => 1 });
  try {
    const { api } = await s.startBot();
    const req = { peer_id: s.group, up_to_cmid: 7 };
    const read = (params: Record<string, string | number>, allow = true) =>
      api.request('messages.markAsRead', params, { allow: () => allow });
    await expect(read(req)).rejects.toThrow();
    s.feed.add(pollMessage(s.group, 7, 'Пенёк, скажи'));
    await wait(() => s.seen.length === 1);
    const denials: Record<string, string | number>[] = [
      { peer_id: s.group },
      { ...req, up_to_cmid: 8 },
      { ...req, up_to_cmid: 0 },
      { ...req, up_to_cmid: '7' },
      { ...req, mark_conversation_as_read: 1 },
      { ...req, peer_id: 73 },
      { ...req, message_ids: 123 },
    ];
    for (const params of denials) await expect(read(params)).rejects.toThrow();
    await expect(read(req, false)).rejects.toThrow();
    await expect(api.request('messages.markAsRead', req, undefined)).rejects.toThrow();
    expect(s.sent.filter((r) => r.method === 'messages.markAsRead')).toHaveLength(0);
    await expect(read(req)).resolves.toBe(1);
    s.change({ ready: true, chats: [{ peer: s.group, generation: 1, allowed: false }] });
    await expect(read(req)).rejects.toThrow();
    expect(s.sent.filter((r) => r.method === 'messages.markAsRead')).toEqual([
      { method: 'messages.markAsRead', params: req },
    ]);
  } finally {
    await s.close();
  }
});

test.each(['повтор', 'отзыв прав', 'поколение', 'отмена'])(
  'обрыв загрузки через сокет шлюза — %s',
  async (mode) => {
    const call = vi.fn<VkApiCall>(async (method) => {
      if (method === 'docs.getMessagesUploadServer')
        return { upload_url: 'https://pu.vk.ru/secret' };
      if (method === 'docs.save') return { type: 'doc', doc: { owner_id: -314, id: 42 } };
      throw Error('unexpected');
    });
    const controller = new AbortController();
    const posted = Promise.withResolvers<void>();
    const interrupted = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const post = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (_url, init) => {
        init?.signal?.addEventListener('abort', () => cancelled.resolve(), { once: true });
        posted.resolve();
        await interrupted.promise;
        throw Object.assign(Error('secret'), { code: 'ECONNRESET' });
      })
      .mockResolvedValueOnce(Response.json({ file: 'private-key' }));
    const s = await gatewayStand({
      uploads: {
        uploadDocument: (peer, file, guard) =>
          uploadVkDocument(
            call,
            peer,
            file,
            guard?.signal,
            post,
            undefined,
            guard?.isCurrent,
            guard?.allow,
          ),
      },
    });
    try {
      const { api } = await s.startBot();
      let permitted = true;
      const allow = vi.fn(() => permitted);
      const upload = api.uploadDocument!(
        s.group,
        { name: 'document.txt', bytes: Buffer.from('Учебный файл') },
        { signal: controller.signal, allow },
      );
      await posted.promise;
      if (mode === 'отзыв прав') permitted = false;
      if (mode === 'поколение') {
        s.change({ ready: true, chats: [{ peer: s.group, generation: 2, allowed: true }] });
        await api.request('messages.getHistory', { peer_id: s.group, count: 1 }, undefined);
      }
      if (mode === 'отмена') {
        controller.abort();
        await expect(upload).rejects.toThrow('gateway_timeout');
        await cancelled.promise;
      }
      interrupted.resolve();
      if (mode === 'повтор') {
        await expect(upload).resolves.toBe('doc-314_42');
        expect(post).toHaveBeenCalledTimes(2);
        expect(call.mock.calls.map(([method]) => method)).toEqual([
          'docs.getMessagesUploadServer',
          'docs.getMessagesUploadServer',
          'docs.save',
        ]);
        expect(allow).toHaveBeenCalledTimes(2);
      } else {
        if (mode !== 'отмена') await expect(upload).rejects.toThrow('VK API request failed');
        expect(post).toHaveBeenCalledOnce();
        expect(call).toHaveBeenCalledOnce();
      }
      expect(s.sent.some((request) => request.method === 'messages.send')).toBe(false);
    } finally {
      interrupted.resolve();
      await s.close();
    }
  },
);

test('набор в личке адресован проверенному пользователю, в беседе сохранён peer_id', async () => {
  const s = await gatewayStand({ request: async () => 1 });
  try {
    const { api } = await s.startBot();
    const type = (params: Record<string, string | number>, allowed = true) =>
      api.request(
        'messages.setActivity',
        { ...params, group_id: 314, type: 'typing' },
        { allow: () => allowed },
      );
    await expect(type({ peer_id: 73, user_id: 100 })).rejects.toThrow();
    await expect(type({ peer_id: 100 })).rejects.toThrow();
    await expect(type({ peer_id: 73 }, false)).rejects.toThrow();
    await expect(type({ peer_id: 73 })).resolves.toBe(1);
    await expect(type({ peer_id: s.group })).resolves.toBe(1);
    expect(s.sent).toEqual([
      { method: 'messages.setActivity', params: { user_id: 73, group_id: 314, type: 'typing' } },
      {
        method: 'messages.setActivity',
        params: { peer_id: s.group, group_id: 314, type: 'typing' },
      },
    ]);
  } finally {
    await s.close();
  }
});
