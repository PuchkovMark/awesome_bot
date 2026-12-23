import { expect, test } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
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
