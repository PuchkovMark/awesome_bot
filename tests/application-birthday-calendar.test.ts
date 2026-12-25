import { expect, test } from 'vitest';
import { birthdayCalendar } from '../src/app/birthday-calendar';
import { birthdaySources } from '../src/storage/birthday-sources';
import { profileFixture, alice, twin, set } from './helpers/profile-fact-fixture';

test('календарь проверяет хвост состава, переживает недоступность порции и отзыв доступа', async () => {
  const f = await profileFixture();
  try {
    const users = Array.from({ length: 119 }, (_, i) => `vk:${41 + i}` as const);
    users.push('vk:9000000042');
    const scope = await f.chat(undefined, users);
    await f.message(scope, twin, '98', Date.now());
    const calls: number[] = [];
    const calendar = birthdayCalendar(f.storage, scope, async (_scope, ids) => {
      calls.push(ids.length);
      if (ids.length === 100) throw Error('VK');
      return new Map(ids.map((user) => [user, { day: 30, month: 12 }]));
    });
    const now = Date.parse('2026-12-30T03:00Z');
    const answer = await calendar.answer(
      new AbortController().signal,
      now,
      'nearestBirthdays',
      alice,
    );
    expect(calls).toEqual([100, 20]);
    expect(answer.text).toContain('30 декабря (сегодня)');
    expect(answer.text).toContain('vk:9000000042 — 30 декабря (сегодня)');
    expect(answer.text.match(/\(сегодня\)/gu)).toHaveLength(20);
    const earlier = await calendar.answer(
      new AbortController().signal,
      now - 86_400_000,
      'nearestBirthdays',
      alice,
    );
    expect(earlier.text).toContain('30 декабря');
    expect(earlier.text).not.toContain('сегодня');
    expect(answer.text).toContain('доступным данным');
    await f.message(scope, twin, '99', Date.now(), false, 'Обычный разговор');
    expect(calendar.current(answer.signature, now)).toBe(true);
    const msg = await f.message(scope, twin, '100', Date.now(), false, 'скрыть');
    birthdaySources(f.storage).update(scope, twin, msg, 'birthdayHide');
    expect(calendar.current(answer.signature, now)).toBe(false);
  } finally {
    await f.close();
  }
});
test('расхождение между VK и профилем разрешает сам автор, скрытие отменяет оба источника', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat();
    const msg = await f.message(scope, alice, '100', Date.now(), false, 'мой день рождения 3 мая');
    await f.change(scope, alice, alice, msg, set('birthday', '3 мая'));
    const calendar = birthdayCalendar(
      f.storage,
      scope,
      async () => new Map([[alice, { day: 4, month: 5 }]]),
    );
    const read = async () =>
      (await calendar.answer(new AbortController().signal, Date.now(), 'myBirthday', alice)).text;
    expect(await read()).toContain('Нет доступной');
    const id = await f.message(scope, alice, '101', Date.now(), false, '3 мая');
    birthdaySources(f.storage).update(scope, alice, id, 'birthdaySet', '3 мая');
    expect(await read()).toContain('3 мая');
    const hidden = await f.message(scope, alice, '102', Date.now(), false, 'скрыть');
    birthdaySources(f.storage).update(scope, alice, hidden, 'birthdayHide');
    expect(await read()).not.toMatch(/[34] мая/u);
  } finally {
    await f.close();
  }
});
