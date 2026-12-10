import { join } from 'node:path';
import { expect, test } from 'vitest';
import { resolveApplicationChat } from '../src/app/setup';
import type { ServiceHandler } from '../src/contracts/bot-service';
import { createSnapshot, openCandidate, openExisting } from '../src/storage/database-backup';
import { reconcileRestore } from '../src/storage/backup-history';
import { ownerServiceNotices } from '../src/storage/owner-service-notices';
import { fixture, peer, ownerId, until } from './helpers/application-response-fixture';
import { storageFixture } from './helpers/storage-fixture';
import { supervisorFixture } from './helpers/bot-service';

test('предупреждения владельца читаются постранично до и после доставки VK и восстановления', async () => {
  const files = storageFixture();
  let handle: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
  const app = await fixture({
    files,
    bindService: (fn) => {
      handle = fn;
      return () => {};
    },
  });
  const socket = await supervisorFixture(1500);
  const reader = openExisting(files.path);
  try {
    await socket.attach((r) => handle(r));
    const read = (extra: object = {}) => socket.call({ operation: 'owner_notices', ...extra });
    expect(await read()).toEqual({ ok: true, value: { notices: [], next: null } });
    app.setPrivateAllowed(false);
    const groups = [peer + 10, peer + 11];
    for (const id of groups) {
      app.setGroupAllowed(id, false);
      await resolveApplicationChat({ databasePath: files.path, ownerId }, `vk:${id}`, 'new');
    }
    await until(() =>
      expect(
        app.db
          .prepare("SELECT count(*) FROM disclosure_publications WHERE kind='owner'")
          .pluck()
          .get(),
      ).toBe(2),
    );
    const page = await read({ limit: 1 });
    expect(page).toMatchObject({
      ok: true,
      value: {
        notices: [
          { kind: 'chat_suspended', reason: 'missing_send_permission', delivery: 'pending' },
        ],
        next: expect.any(String),
      },
    });
    const one = page.value as { next: string; notices: { id: string }[] };
    const page2 = await read({ cursor: one.next, limit: 1 });
    expect(page2).toMatchObject({
      ok: true,
      value: { next: null, notices: [{ at: new Date(app.start).toISOString() }] },
    });
    expect((page2.value as typeof one).notices[0]!.id).not.toBe(one.notices[0]!.id);
    expect(await read({ limit: 1 })).toEqual(page);
    await app.restart(true, groups);
    app.setPrivateAllowed(true);
    await until(() =>
      expect(
        app.sends.filter((s) => s.peer_id === 73 && s.text.includes('ждёт права отправки')),
      ).toHaveLength(2),
    );
    const delivered = await read({ limit: 1 });
    expect(delivered).toMatchObject({
      value: { notices: [{ id: one.notices[0]!.id, delivery: 'delivered' }] },
    });
    expect(await read({ limit: 1 })).toEqual(delivered);
    expect(
      app.sends.filter((s) => s.peer_id === 73 && s.text.includes('ждёт права отправки')),
    ).toHaveLength(2);
    const saved = join(files.directory, 'owner.sqlite'),
      candidate = join(files.directory, 'candidate.sqlite');
    await createSnapshot(reader, saved, 'owner-notices', app.start);
    await openCandidate(saved, candidate, 'owner-notices', app.start + 1);
    expect(
      ownerServiceNotices(app.db, app.start + 30 * 86_400_000, 30, undefined, 50).notices,
    ).toEqual([]);
    await app.stop();
    app.db.prepare('DELETE FROM chat_connections WHERE chat_id=?').run('vk:' + groups[0]);
    app.db
      .prepare(
        "UPDATE disclosure_publications SET notice_created_at=NULL WHERE chat_id=? AND kind='owner'",
      )
      .run('vk:' + groups[1]);
    const restored = openExisting(candidate, false);
    try {
      reconcileRestore(restored, reader, app.start + 1, 30 * 86_400_000);
      expect(ownerServiceNotices(restored, app.start + 1, 30, undefined, 50).notices).toEqual([]);
    } finally {
      restored.close();
    }
    expect(await socket.call({ operation: 'owner_notices', cursor: 'bad' })).toEqual({
      ok: false,
      error: 'invalid_request',
    });
  } finally {
    reader.close();
    await socket.close();
    await app.close();
    files.cleanup();
  }
});
