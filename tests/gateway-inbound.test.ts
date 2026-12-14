import { expect, test } from 'vitest';
import { fixture } from './helpers/application-response-fixture';
import { gatewayStand, wait } from './helpers/gateway-stand';
import { pollMessage } from './helpers/vk-poll-pages';
test('первая команда, журнал и следующая команда после повторного подключения живого Пенька', async () => {
  const messages = new Map<number, unknown>();
  let cmid = 100;
  const s = await gatewayStand({
    async request(method, args) {
      if (method === 'users.get') return [{ id: 41, first_name: 'Тест' }];
      if (method === 'messages.isMessagesFromGroupAllowed') return { is_allowed: 1 };
      if (method === 'messages.getConversationMembers')
        return { items: [{ member_id: 41 }, { member_id: -314, is_admin: true }], count: 2 };
      if (method === 'messages.getConversationsById')
        return {
          items: [
            {
              peer: { id: Number(args.peer_ids) },
              chat_settings: { state: 'in' },
              can_write: { allowed: true },
            },
          ],
        };
      if (method === 'messages.send') {
        const published = {
          peer_id: Number(args.peer_ids),
          conversation_message_id: ++cmid,
          from_id: -314,
          date: Math.floor(Date.now() / 1000),
          text: args.message,
          out: 1,
          random_id: args.random_id,
        };
        messages.set(cmid, published);
        return [published];
      }
      if (method === 'messages.getByConversationMessageId')
        return { items: [messages.get(Number(args.conversation_message_ids))].filter(Boolean) };
      return { items: [] };
    },
  });
  const send = (id: number) => {
    const evt = pollMessage(41, id, '/помощь');
    messages.set(id, evt.object.message);
    s.feed.add(evt);
  };
  try {
    const app = await fixture({ gatewaySocket: s.socket, startAt: 'real' });
    try {
      const sent = () =>
        s.sent.filter(
          (x) =>
            x.method === 'messages.send' &&
            String(x.params.message).startsWith('Доступные команды'),
        );
      send(7);
      await wait(() => sent().length === 1 && s.feed.requests.includes('1'));
      expect(app.sends).toEqual([]);
      expect(app.complete).not.toHaveBeenCalled();
      await s.stopGateway();
      await s.start();
      await wait(() => s.feed.requests.length > 2);
      await wait(() => s.connected());
      send(7);
      send(9);
      await wait(() => sent().length === 2 && s.feed.requests.includes('3'));
      expect(
        app.db
          .prepare(
            "SELECT platform_message_id FROM messages WHERE chat_id='vk:41' AND role='user' ORDER BY id",
          )
          .pluck()
          .all(),
      ).toEqual(['7', '9']);
    } finally {
      await app.close();
    }
  } finally {
    await s.close();
  }
}, 20000);
