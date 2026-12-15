import type { ConnectionScope, ChatAction } from '../src/contracts/index';
import { expect, test } from 'vitest';
import { gatewayStand } from './helpers/gateway-stand';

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
