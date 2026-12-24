import { expect, test } from 'vitest';
import { participantAnswer } from '../src/app/participant-answers';
import { profileFixture, alice, twin, set } from './helpers/profile-fact-fixture';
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
