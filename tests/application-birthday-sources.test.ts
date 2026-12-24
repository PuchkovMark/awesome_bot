import { expect, test } from 'vitest';
import { parseBirthday, resolveBirthday } from '../src/core/birthdays/sources';
import { verifiedInference } from '../src/storage/profile-inference-evidence';
import { birthdaySources } from '../src/storage/birthday-sources';
import { profileFixture, alice, twin } from './helpers/profile-fact-fixture';
import { scopeFor } from './helpers/connection-scope';
test('дата требует собственного утверждения и настоящего дня календаря', () => {
  expect(parseBirthday('29.02.2000')).toEqual({ day: 29, month: 2 });
  expect(parseBirthday('третьего мая')).toEqual({ day: 3, month: 5 });
  for (const text of ['24', '31 апреля', '32.5', '12.13', '29.02.2001', 'в мае', '2026'])
    expect(parseBirthday(text)).toBeUndefined();
  expect(verifiedInference('У меня день рождения 12 мая', 'birthday', '12 мая')).toMatchObject({
    fieldKey: 'birthday',
  });
  expect(verifiedInference('мой др третьего мая', 'birthday', 'третьего мая')).toBeTruthy();
  for (const text of [
    'Мой др 12 мая?',
    'У друга день рождения 12 мая',
    '«мой др 12 мая»',
    'Шучу, мой др 12 мая',
    'Встреча 12 мая',
  ])
    expect(verifiedInference(text, 'birthday', '12 мая')).toBeNull();
  const a = { day: 2, month: 1 },
    b = { day: 5, month: 2 };
  expect(resolveBirthday([a, b])).toBeUndefined();
  expect(resolveBirthday([a, b], a)).toEqual(a);
  expect(resolveBirthday([b, b])).toEqual(b);
});
test('отказ и скрытие не смешиваются, новая база и открытие после изменения', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat();
    const store = birthdaySources(f.storage);
    const write = async (action: string, id: number, argument?: string) => {
      const source = await f.message(scope, alice, String(id), Date.now(), false, 'дата ' + id);
      return store.update(scope, alice, source, action, argument);
    };
    await write('birthdaySet', 1, '3 мая');
    expect(store.roster(scope).get(alice)?.override).toEqual({ day: 3, month: 5 });
    await write('birthdayOptOut', 2);
    expect(store.roster(scope).get(alice)?.skip).toBe(true);
    expect(store.roster(scope).get(twin)?.skip).toBe(false);
    await write('birthdayHide', 3);
    expect(store.roster(scope).has(alice)).toBe(false);
    await f.reopen();
    expect(birthdaySources(f.storage).roster(scopeFor(f.storage, scope.chatId)).has(alice)).toBe(
      false,
    );
  } finally {
    await f.close();
  }
});
