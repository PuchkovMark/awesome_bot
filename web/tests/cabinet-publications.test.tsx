// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { pinLink } from '../src/chats/controls/Pins';
test('проверка допускает только ссылку на одно сообщение текущей беседы', () => {
  const chat = 'vk:2000000001';
  expect(pinLink('https://vk.com/im?sel=c1&cmid=5', chat)).toBe('5');
  expect(pinLink('https://vk.com/im/convo/2000000001?cmid=44', chat)).toBe('44');
  for (const url of [
    'https://vk.com/im?sel=c2&cmid=5',
    'https://vk.com/im?sel=c1&cmid=5&cmid=6',
    'https://other.example/im?sel=c1&cmid=5',
    '',
  ])
    expect(pinLink(url, chat)).toBeUndefined();
});
