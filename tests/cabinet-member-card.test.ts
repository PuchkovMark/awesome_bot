import { expect, test } from 'vitest';
import { profileFixture, alice, twin, group } from './helpers/profile-fact-fixture';
import { readMemberCard } from '../src/app/cabinet-member-card';
import { validMemberResponse } from '../src/contracts/member-response';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
test('карточка привязана к автору, режиму и актуальному подключению', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(group, [alice, twin]);
    f.deliver(scope);
    const q = {
      operation: 'member_card',
      view: 'owner',
      user: twin,
      period: 'year',
      generation: scope.generation,
      chatId: group,
      offset: 0,
    } as const;
    expect(cabinetQuery(q)).toEqual(q);
    const read = (owner: boolean) => readMemberCard(f.storage, alice, q, owner, Date.now());
    expect(read(false)).toBeNull();
    const card = read(true);
    expect(validMemberResponse(q, card)).toBe(true);
    expect(validMemberResponse({ ...q, user: alice }, card)).toBe(false);
    expect(
      validMemberResponse(q, {
        ...card,
        stats: { ...card!.stats, timeline: { total: {}, points: [], weekdays: [] } },
      }),
    ).toBe(false);
    expect(
      validMemberResponse(q, {
        ...card,
        profile: {
          ...card!.profile,
          restricted: true,
          pairs: [{ question: 'Имя', answer: 'скрыто' }],
        },
      }),
    ).toBe(false);
    expect(readMemberCard(f.storage, alice, { ...q, view: 'local' }, true, Date.now())).toBeNull();
    expect(
      readMemberCard(f.storage, alice, { ...q, generation: q.generation + 1 }, true, Date.now()),
    ).toBeNull();
  } finally {
    await f.close();
  }
});
