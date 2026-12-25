import { expect, test } from 'vitest';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import {
  drawingPhotos,
  visibleDrawings,
  recordDrawingRepeat,
  drawingLifetime,
} from '../src/storage/drawing-archive';
import { questionnairePictureStore } from '../src/storage/questionnaire-picture';
import { createContextAuthority } from '../src/core/authorization/context';
import { createToolRegistry } from '../src/tools/registry';
import { drawingArchiveTool } from '../src/tools/drawing-archive';
import type { ConnectionScope, UserId } from '../src/contracts/index';
import type { DrawingQuery } from '../src/contracts/drawing-archive';
import { FakeAdapter } from './helpers/fake-adapters';
import {
  alice,
  twin,
  admin,
  group,
  neighbor,
  profileFixture,
} from './helpers/profile-fact-fixture';

test('две беседы и две лички, смешанная подборка и отзыв до повторной отправки', async () => {
  const f = await profileFixture();
  try {
    const [first, second, dm, other] = [
      await f.chat(group, [alice, twin, admin, group]),
      await f.chat(neighbor),
      await f.chat(alice, [alice]),
      await f.chat(twin, [twin]),
    ];
    const now = Date.now(),
      db = lifecycleBackend(f.storage).transaction(first, (database) => database);
    const ids: number[] = [];
    for (const scope of [first, second, dm, other]) {
      const users: UserId[] = scope === dm ? [alice] : scope === other ? [twin] : [twin, alice];
      for (const user of users) {
        const msg = await f.message(scope, user, 'src' + ids.length, now - 2);
        const id = Number(
          db
            .prepare(
              `INSERT INTO drawing_archive(chat_id,generation,request_id,material_id,user_id,created_at,expires_at,kind,delivery,media_type,photo) VALUES (?,?,?,?,?,?,?,'edit','delivered','image/png',x'01')`,
            )
            .run(scope.chatId, scope.generation, msg, msg, user, now - 1, now - 1 + drawingLifetime)
            .lastInsertRowid,
        );
        ids.push(id);
      }
    }
    const q: DrawingQuery = { actor: alice, from: 100, through: now };
    expect(visibleDrawings(db, dm, q, now)?.rows.map((row) => row.id)).toEqual([ids[4]!]);
    expect(visibleDrawings(db, other, q, now)).toBeUndefined();
    expect(visibleDrawings(db, second, q, now)?.rows.map((row) => row.id)).toEqual([
      ids[3]!,
      ids[2]!,
    ]);
    const reader: DrawingQuery = { ...q, actor: group };
    expect(visibleDrawings(db, first, reader, now)?.rows.map((row) => row.id)).toEqual([
      ids[1],
      ids[0],
    ]);
    expect(visibleDrawings(db, { ...first }, q, now)).toBeUndefined();
    expect(drawingPhotos(db, first, reader, [ids[0]!], now)).toHaveLength(1);
    const leave = db.prepare(
      "UPDATE chat_participants SET status='left' WHERE chat_id=? AND user_id=?",
    );
    leave.run(group, group);
    expect(visibleDrawings(db, first, reader, now)).toBeUndefined();
    expect(drawingPhotos(db, first, reader, [ids[0]!], now)).toBeUndefined();
    expect(drawingPhotos(db, first, q, [ids[2]!], now)).toBeUndefined();
    expect(drawingPhotos(db, first, q, [ids[4]!], now)).toBeUndefined();
    expect(visibleDrawings(db, first, { ...q, description: 'Луна' }, now)?.previewOnly).toBe(true);
    expect(
      visibleDrawings(db, first, { ...q, actor: admin, privateOnly: true }, now)?.rows,
    ).toEqual([]);
    db.prepare('INSERT INTO drawing_archive_gaps VALUES(?,?,?)').run(
      group,
      first.generation,
      now - 1,
    );
    expect(visibleDrawings(db, first, q, now)?.partial).toBe(true);
    db.prepare(
      "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp,sender_bot,attachment_count) VALUES(?,'22','vk:-42','Пенёк','assistant','',?,1,2)",
    ).run(group, now);
    recordDrawingRepeat(db, first, ids.slice(0, 2), '22', now);
    db.prepare(
      "INSERT INTO questionnaire_progress(chat_id,generation,user_id,attempt,presentation,template,state,answers) VALUES(?,?,?,'one','test','{}','active','[]')",
    ).run(group, first.generation, alice);
    const target = { scope: first, user: alice } as const;
    const photos = questionnairePictureStore(f.storage);
    const selection = photos.drawings(target, '22', now);
    expect(selection).toHaveLength(2);
    expect(selection[0]).toBeUndefined();
    expect(selection[1]).toBe(ids[1]!);
    expect(photos.offer(target, { drawing: ids[0]! }, '23', now, now)).toBeUndefined();
    const code = photos.offer(target, { drawing: ids[1]! }, '24', now, now)!;
    expect(code).toBeTruthy();
    leave.run(group, twin);
    expect(drawingPhotos(db, first, q, [ids[0]!], now)).toBeUndefined();
    db.prepare('DELETE FROM messages WHERE chat_id=? AND platform_message_id=?').run(group, 'src1');
    expect(photos.commit(target, code, Buffer.from('x'), now)).toBeUndefined();
    expect(drawingPhotos(db, first, q, ids.slice(0, 2), now)).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('полночь по Москве, переход к следующей тройке, повторная проверка прав', async () => {
  const scope = { chatId: 'test-a:group', generation: 1 } as unknown as ConnectionScope;
  const at = Date.parse('2026-12-22T00:15:00+03:00');
  let allowed = true;
  const adapter = new FakeAdapter('test-a');
  const calls: DrawingQuery[] = [];
  const make = (userId: UserId = 'test-a:1') => {
    const principal = createContextAuthority('test-a:owner').create({ scope, userId });
    const archive = drawingArchiveTool({
      principal,
      group: true,
      at,
      timezone: 'Europe/Moscow',
      permitted: () => allowed,
      resolve: () => undefined,
      read: (q) => {
        calls.push(q);
        return {
          partial: false,
          previewOnly: false,
          rows: Array.from({ length: 4 }, (_, i) => ({
            id: i + 5,
            author: userId,
            name: 'Автор',
            created: at - 3600000,
            delivery: 'delivered',
            kind: 'edit',
            material: 20 + i,
            source: 20 + i,
          })),
        };
      },
      load: (_q, ids) => ids.map(() => ({ mediaType: 'image/png', base64: 'AQ==' })),
    });
    const registry = createToolRegistry(
      [archive.tool],
      {
        chatId: scope.chatId,
        userId,
        platform: adapter.platform,
        adapter,
        isAdmin: false,
        authorization: principal,
      },
      () => true,
    );
    return {
      archive,
      call: async (next?: string) =>
        registry.execute(
          {
            id: 't',
            name: 'drawing_archive',
            arguments: JSON.stringify({ view: 'show', period: 'вчера', next }),
          },
          await registry.schemas(),
          true,
        ),
    };
  };
  const first = make(),
    page = await first.call();
  expect(calls[0]?.from).toBe(Date.parse('2026-12-21T00:00:00+03:00'));
  expect(first.archive.publication()?.ids).toEqual([5, 6, 7]);
  const { next } = JSON.parse(page.text) as { next: string };
  expect((await make('test-a:2').call(next)).outcome).toBe('denied');
  const second = make();
  await second.call(next);
  expect(second.archive.publication()?.ids).toEqual([8]);
  allowed = false;
  expect(second.archive.publication()).toBeUndefined();
});
