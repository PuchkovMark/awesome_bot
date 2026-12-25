import { expect, test } from 'vitest';
import type { ConnectionScope } from '../src/contracts/index';
import { gatewayStand } from './helpers/gateway-stand';

test('порог адреса не обрывает смешанный список дат, неизвестные участники не запрашиваются', async () => {
  const people = [1_999_999_999, 2_000_000_000, 3_000_000_042, 10_000_000_042];
  const s = await gatewayStand({
    async request(method) {
      if (method === 'messages.getConversationMembers')
        return { items: people.map((member_id) => ({ member_id })) };
      if (method === 'users.get')
        return people.map((id, i) => ({ id, bdate: i === 1 ? '' : `${i + 1}.5.2000` }));
      throw Error('Неожиданный запрос');
    },
  });
  try {
    const bot = await s.startBot();
    const scope = { chatId: `vk:${s.group}`, generation: 1 } as ConnectionScope;
    const signal = new AbortController().signal;
    const users = [...people, 99].map((id) => `vk:${id}` as const);
    expect([...(await bot.birthdays(scope, users, signal))]).toEqual([
      ['vk:1999999999', { day: 1, month: 5 }],
      ['vk:2000000000', null],
      ['vk:3000000042', { day: 3, month: 5 }],
      ['vk:10000000042', { day: 4, month: 5 }],
    ]);
    expect(s.sent.map((call) => call.params)).toEqual([
      { peer_id: s.group, member_ids: [...people, 99].join(',') },
      { user_ids: people.join(','), fields: 'bdate' },
    ]);
    for (const invalid of ['tg:41', 'vk:-42', 'vk:9007199254740993', 'vk:0041'] as const)
      expect((await bot.birthdays(scope, [invalid], signal)).size).toBe(0);
    expect(s.sent).toHaveLength(2);
  } finally {
    await s.close();
  }
});

test('шлюз независимо ограничивает состав, отбрасывает год и не кеширует дату', async () => {
  let removed = false;
  const s = await gatewayStand({
    async request(method) {
      if (method === 'messages.getConversationMembers')
        return { items: [41, 42, 43, 44].map((member_id) => ({ member_id })) };
      if (method === 'users.get')
        return [
          removed ? { id: 41 } : { id: 41, bdate: '29.2.2000', first_name: 'имя' },
          { id: 42, bdate: '5.7' },
          { id: 43 },
          { id: 44, bdate: '31.11' },
        ];
      throw Error('unexpected');
    },
  });
  try {
    const bot = await s.startBot();
    const scope = { chatId: `vk:${s.group}`, generation: 1 } as ConnectionScope;
    const signal = new AbortController().signal;
    const query = () => bot.birthdays(scope, ['vk:41', 'vk:42', 'vk:43', 'vk:44', 'vk:99'], signal);
    expect([...(await query())]).toEqual([
      ['vk:41', { day: 29, month: 2 }],
      ['vk:42', { day: 5, month: 7 }],
      ['vk:43', null],
    ]);
    expect(s.sent.at(-1)?.params).toEqual({ user_ids: '41,42,43,44', fields: 'bdate' });
    removed = true;
    expect((await query()).get('vk:41')).toBeNull();
    expect((await bot.birthdays({ ...scope, generation: 2 }, ['vk:41'], signal)).size).toBe(0);
    await expect(bot.birthdays(scope, ['vk:41', 'vk:41'], signal)).rejects.toThrow();
    await expect(
      bot.birthdays(
        scope,
        Array.from({ length: 101 }, (_, i) => `vk:${i + 1}` as const),
        signal,
      ),
    ).rejects.toThrow();
    await expect(
      bot.api.request('users.get', { user_ids: '41', fields: 'bdate' }, {}),
    ).rejects.toThrow();
    expect(s.sent).toHaveLength(4);
  } finally {
    await s.close();
  }
});
