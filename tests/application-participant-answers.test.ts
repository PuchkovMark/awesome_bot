import { expect, test } from 'vitest';
import { participantAnswer } from '../src/app/participant-answers';
import { profileFixture, alice, twin, set } from './helpers/profile-fact-fixture';
import { scopeFor } from './helpers/connection-scope';

test('номер участника совпадает с адресом соседней беседы, факты остаются в своих группах', async () => {
  const f = await profileFixture();
  try {
    const person = 'vk:3000000042';
    const members = [alice, 'vk:1999999999', 'vk:2000000000', person, 'vk:10000000042'] as const;
    const here = await f.chat(undefined, members);
    const there = await f.chat(person, [alice]);
    for (const [scope, user, value] of [
      [here, person, 'Шахматы'],
      [there, alice, 'Астрономия'],
    ] as const) {
      const id = await f.message(scope, user, '1', Date.now(), false, value);
      expect((await f.change(scope, user, user, id, set('interest', value))).allowed).toBe(true);
    }
    await f.reopen();
    const interests = (scope: typeof here, user: typeof alice | typeof person) =>
      participantAnswer(f.storage, scopeFor(f.storage, scope.chatId), 'memberInterest', undefined, [
        user,
      ])?.text;
    expect(interests(here, person)).toContain('Шахматы');
    expect(interests(here, person)).not.toContain('Астрономия');
    expect(interests(there, alice)).toContain('Астрономия');
    expect(interests(there, person)).toContain('Уточните участника');
  } finally {
    await f.close();
  }
});

test('интерес засчитывается человеку один раз, отказ и отрицание остаются за пределами ответа', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat();
    for (const [user, id, field, value] of [
      [alice, 1, 'interest', 'шахматы'],
      [alice, 2, 'Какие хобби?', 'Шахматы, кофе'],
      [twin, 3, 'interest', 'не люблю шахматы'],
    ] as const) {
      const msg = await f.message(scope, user, String(id), Date.now(), false, value);
      expect((await f.change(scope, user, user, msg, set(field, value))).allowed).toBe(true);
    }
    expect(participantAnswer(f.storage, scope, 'countInterest', 'шахматы')?.text).toContain('1');
    expect(participantAnswer(f.storage, scope, 'memberInterest', 'Саши')?.text).not.toContain(
      'кофе',
    );
  } finally {
    await f.close();
  }
});
