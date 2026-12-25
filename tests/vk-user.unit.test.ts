import { expect, test } from 'vitest';
import { isVkGroupChatId } from '../src/channels/vk/normalize';
import { isVkUserId, vkUserLocalId, vkUserNumber } from '../src/contracts/vk-user';

test.each([
  1,
  1_999_999_999,
  2_000_000_000,
  3_000_000_042,
  10_000_000_042,
  Number.MAX_SAFE_INTEGER,
])('номер участника %i проверяется независимо от адреса беседы', (id) => {
  const user = `vk:${id}`;
  expect(vkUserNumber(id)).toBe(id);
  expect(isVkUserId(user)).toBe(true);
  expect(vkUserLocalId(user)).toBe(id);
  expect(isVkGroupChatId(user)).toBe(id >= 2_000_000_000);
});

test('принимаются только точные числовые ID и канонические ссылки на людей VK', () => {
  for (const id of [0, -7, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '42', null, true]) {
    expect(vkUserNumber(id)).toBeUndefined();
  }
  for (const id of [
    'vk:0',
    'vk:-7',
    'vk:1.5',
    'vk:9007199254740993',
    'vk:042',
    'vk:+42',
    'vk:42 ',
    'vk:42\n',
    'vk: 42',
    'vk:1e3',
    'vk:0x10',
    'tg:42',
    'vk:42:1',
    '42',
    42,
    null,
  ]) {
    expect(isVkUserId(id)).toBe(false);
    expect(vkUserLocalId(id)).toBeUndefined();
  }
});
