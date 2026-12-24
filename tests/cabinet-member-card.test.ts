import { expect, test } from 'vitest';
import { profileFixture, alice, twin, group } from './helpers/profile-fact-fixture';
import { readMemberCard, readCard } from '../src/app/cabinet-member-card';
import { validMemberResponse } from '../src/contracts/member-response';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
test('карточка привязана к автору, режиму и актуальному подключению', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(group, [alice, twin]);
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
    for (const operation of ['member_check', 'member_stats', 'member_gallery'] as const) {
      const request = { ...q, operation };
      expect(cabinetQuery(request)).toEqual(request);
      const piece = readCard(f.storage, alice, request, true, Date.now());
      expect(piece).not.toHaveProperty('profile');
      expect(validMemberResponse(request, piece)).toBe(true);
      expect(validMemberResponse(request, { ...piece, profile: card!.profile })).toBe(false);
      expect(readCard(f.storage, alice, request, false, Date.now())).toBeNull();
      if (operation === 'member_check')
        expect(piece).toMatchObject({ profileVersion: card?.profileVersion });
    }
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
