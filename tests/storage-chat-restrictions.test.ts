import { expect, test } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
import {
  addRestriction,
  claimWarning,
  liftRestriction,
  restriction,
  reserveAttempt,
} from '../src/storage/chat-restrictions';
test('мут и бан независимы, попытки уникальны, срок полуоткрытый', async () => {
  const { db, scope, storage } = await controlFixture();
  try {
    const user = 'vk:52';
    const id = addRestriction(db, scope, user, 'mute', 100, 90000, null)!;
    addRestriction(db, scope, user, 'ban', 100, null, 1);
    const mute = restriction(db, scope, user, 'mute', 100)!;
    expect(restriction(db, scope, user, 'mute', 99)).toBeUndefined();
    expect(restriction(db, scope, user, 'mute', 90000)).toBeUndefined();
    expect(reserveAttempt(db, mute, '13')).toBe(true);
    expect(reserveAttempt(db, mute, '13')).toBe(false);
    expect(claimWarning(db, id, 100)).toBe(true);
    expect(claimWarning(db, id, 60099)).toBe(false);
    expect(claimWarning(db, id, 60100)).toBe(true);
    expect(liftRestriction(db, scope, id, user)).toBe(true);
    expect(restriction(db, scope, user, 'ban', 100000)).toBeDefined();
  } finally {
    await storage.close();
  }
});
