import { expect, test } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
import { addRestriction, restrictions } from '../src/storage/chat-restrictions';
import { restoreRestrictions } from '../src/storage/restore-restrictions';
test('восстановление берёт только актуальные ограничения той же беседы', async () => {
  const backup = await controlFixture(),
    live = await controlFixture();
  try {
    addRestriction(backup.db, backup.scope, 'vk:7', 'ban', 1, null, 1);
    addRestriction(live.db, live.scope, 'vk:17', 'mute', 2, 200, null);
    restoreRestrictions(backup.db, live.db, 10);
    expect(restrictions(backup.db, backup.scope, 10)).toMatchObject([
      { user: 'vk:17', kind: 'mute' },
    ]);
  } finally {
    await live.storage.close();
    await backup.storage.close();
  }
});
