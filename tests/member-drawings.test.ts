import { expect, test } from 'vitest';
import { profileFixture, alice, twin, group, profileNotice } from './helpers/profile-fact-fixture';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { drawingArchiveDisclosure } from '../src/core/chat-onboarding/introduction-text';
import { memberGallery, drawingLifetime, memberImage } from '../src/storage/drawing-archive';

test('12 доставок, две доступные работы, повтор и отказ не дают дополнительных картинок', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(group, [alice, twin]);
    f.deliver(scope, 10, {
      ...profileNotice,
      detailsText: drawingArchiveDisclosure,
      profileNotice: drawingArchiveDisclosure,
    });
    const now = Date.now(),
      from = now - 50 * 86400000;
    for (let i = 0; i < 13; i++) {
      const at = i < 10 ? from + i + 1 : now - 20 + i;
      const source = await f.message(scope, alice, String(100 + i), at);
      lifecycleBackend(f.storage).transaction(scope, (db) => {
        db.prepare("INSERT OR IGNORE INTO member_events VALUES(?,?,?,?,?,'drawing',?,1)").run(
          group,
          scope.generation,
          alice,
          at,
          'work:' + source,
          i === 12 ? 'failed' : 'delivered',
        );
        if (i >= 10)
          db.prepare(
            "INSERT INTO drawing_archive(chat_id,generation,user_id,request_id,material_id,created_at,expires_at,kind,delivery,media_type,photo) VALUES(?,?,?,?,?,?,?,'drawing',?,'image/jpeg',?)",
          ).run(
            group,
            scope.generation,
            alice,
            source,
            source,
            at,
            at + drawingLifetime,
            i === 12 ? 'failed' : 'delivered',
            Buffer.from('test'),
          );
      });
    }
    lifecycleBackend(f.storage).transaction(scope, (db) => {
      const gallery = memberGallery(db, scope, twin, alice, false, from, now, now);
      expect(gallery).toMatchObject({ count: 12, available: 2 });
      const key = 'drawing-' + gallery!.items[0]!.id;
      expect(
        memberImage(db, scope, twin, alice, false, from, now, now, key)?.bytes.toString(),
      ).toBe('test');
      expect(memberImage(db, scope, twin, twin, false, from, now, now, key)).toBeUndefined();
      expect(
        memberImage(db, scope, twin, alice, false, from, now, now + drawingLifetime, key),
      ).toBeUndefined();
    });
  } finally {
    await f.close();
  }
});
