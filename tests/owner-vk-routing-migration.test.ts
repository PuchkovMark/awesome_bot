import { expect, test } from 'vitest';
import Database from 'better-sqlite3';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { openStorage } from '../src/storage/index';
import { privateBridgeStore } from '../src/storage/vk-private-bridge';
import { storageFixture } from './helpers/storage-fixture';

test('обновление 102 сохраняет старые решения, частичные квитанции, неопределённость и запрет повтора', async () => {
  const files = storageFixture();
  const db = new Database(files.path);
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 102));
    db.exec(`INSERT INTO vk_private_links(community,peer,epoch,boundary) VALUES(314,73,'old',1);
      INSERT INTO vk_private_routes(community,peer,epoch,cmid,route,state,issued,parts) VALUES
      (314,73,'old',1,'pair','done',1,1),(314,73,'old',2,'bot','done',0,NULL),
      (314,73,'old',3,'harness','unconfirmed',1,2),(314,73,'old',4,'harness','pending',1,2);
      INSERT INTO vk_private_deliveries VALUES(314,73,4,0,200,1000,5),(314,73,4,1,201,1000,NULL);`);
    migrate(db);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.prepare('SELECT length(route_key) FROM vk_private_links').pluck().get()).toBe(32);
  } finally {
    db.close();
  }
  const storage = await openStorage(files.path);
  try {
    const s = privateBridgeStore(storage, 314, 73);
    expect(s.next()).toMatchObject({ cmid: 4, issued: 1, parts: 2 });
    expect(s.part(4, 1)).toMatchObject({ send_id: 201, received: null });
    expect(s.owner.author('old', 5)).toEqual({ role: 'harness', harnessInput: 4 });
    expect(s.receipt(3)).toMatchObject({ state: 'unconfirmed' });
    expect(s.receipt(2)).toMatchObject({ route: 'bot' });
    expect(s.receipt(1)).toMatchObject({ route: 'pair' });
    s.detach();
    expect(s.owner.author('old', 5)).toBeUndefined();
    expect(s.next()).toBeUndefined();
  } finally {
    await storage.close();
    files.cleanup();
  }
});
