import { expect, test } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
import { validControls } from '../src/contracts/cabinet-controls';

test('обе роли видят смешанный состав, ID человека не изменяет адрес операции', async () => {
  const users = ['vk:1999999999', 'vk:2000000000', 'vk:3000000042', 'vk:10000000042'] as const;
  const f = await controlFixture({
    controlMembers: async () => ({
      complete: true,
      people: users.length,
      members: users.map((userId) => ({ userId, role: 'member' as const })),
    }),
    memberNames: async () => new Map(users.map((id) => [id, 'Саша'])),
  });
  try {
    for (const [actor, operation] of [
      [f.actor, 'local_controls'],
      [f.owner, 'owner_controls'],
    ] as const) {
      const res = await f.call(actor, { ...f.target, operation, panel: 'people' }, f.session);
      if (!res.ok || !validControls(res.value)) throw Error('Не удалось прочитать состав');
      const expected = res.value.token;
      for (const user of users)
        expect(res.value.people).toContainEqual(
          expect.objectContaining({ user, name: 'Саша', present: true }),
        );
      const prepare = (user: string) => ({
        ...f.target,
        operation: actor === f.actor ? 'local_prepare' : 'owner_prepare',
        requestId: 'member-request-252',
        ticket: null,
        expected,
        action: { kind: 'grant', user },
      });
      for (const user of users) expect(cabinetQuery(prepare(user))).toEqual(prepare(user));
      for (const user of ['vk:-1', 'vk:0', 'vk:01', 'vk:9007199254740993', 'tg:42'])
        expect(cabinetQuery(prepare(user))).toBeUndefined();
    }
  } finally {
    await f.storage.close();
  }
});

test('назначение Пенька требует свежего полного состава и отдельного подтверждения', async () => {
  const user = 'vk:42';
  let complete = false;
  const { save, storage, actor, call, target } = await controlFixture({
    controlMembers: async () =>
      complete
        ? { complete: true, people: 1, members: [{ userId: user, role: 'member' }] }
        : { complete: false },
  });
  try {
    expect(await save({ kind: 'grant', user }, true)).toBe('invalid');
    complete = true;
    expect(await save({ kind: 'grant', user })).toBe('invalid');
    expect(await save({ kind: 'grant', user }, true)).toBe('done');
    expect(
      await call(actor, { ...target, operation: 'local_controls', panel: 'people' }),
    ).toMatchObject({
      value: {
        people: expect.arrayContaining([
          expect.objectContaining({ user, role: 'member', bot: 'explicit', canAssign: true }),
          expect.objectContaining({ user: actor, bot: 'explicit', canAssign: false }),
        ]),
      },
    });
    expect(await save({ kind: 'remove', user: actor }, true)).toBe('invalid');
    complete = false;
    expect(await save({ kind: 'remove', user }, true)).toBe('done');
  } finally {
    await storage.close();
  }
});
