import { expect, test } from 'vitest';
import { readVkMembershipHistory } from '../src/channels/vk/membership-history';

test('история учитывает людей независимо от диапазона ID и сверяет повтор с составом', async () => {
  const peer = 2_000_000_005;
  const person = 3_000_000_042;
  const movement = (date: number, type: string, actor = person) => ({
    peer_id: peer,
    conversation_message_id: date,
    date,
    from_id: actor,
    action: { type, member_id: person },
  });
  const rows = [
    movement(1, 'chat_invite_user_by_link'),
    movement(2, 'chat_kick_user'),
    movement(3, 'chat_invite_user_by_link'),
    movement(4, 'chat_kick_user', 41),
    { ...movement(5, 'chat_kick_user'), peer_id: person },
    { ...movement(6, 'chat_kick_user'), action: undefined, text: 'Покинул беседу' },
  ];
  const members = [
    { member_id: person, join_date: 3 },
    { member_id: 10_000_000_042, join_date: 5 },
    { member_id: -17, join_date: 6 },
  ];
  const result = await readVkMembershipHistory(
    {
      async request(method, args) {
        expect(args.peer_id).toBe(peer);
        return method === 'messages.getConversationMembers'
          ? { count: members.length, items: members }
          : { items: rows };
      },
    },
    peer,
    [1, 2],
    0,
    6000,
    0,
  );
  expect(result.movements).toEqual([
    { user: 'vk:3000000042', at: 1000, change: 'joined', occurrences: 1 },
    { user: 'vk:3000000042', at: 2000, change: 'left', occurrences: 1 },
    { user: 'vk:3000000042', at: 3000, change: 'joined', occurrences: 1 },
    { user: 'vk:3000000042', at: 4000, change: 'removed', occurrences: 1 },
    { user: 'vk:10000000042', at: 5000, change: 'joined', occurrences: 1 },
  ]);
});
