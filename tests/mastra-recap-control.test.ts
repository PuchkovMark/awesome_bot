import { expect, test } from 'vitest';
import { workControls } from '../src/app/author-work-control';
import { authorWork } from '../src/storage/author-work-control';
import { openStorage } from '../src/storage/index';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { recapRequestStore } from '../src/storage/recap-request-store';
import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { holdAuthorWork } from '../src/storage/long-task-queue';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

test('два пересказа в группе, пауза, перезапуск, отмена и неопределённая доставка', async () => {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  const chat = 'vk:2000000081';
  const period = { from: 0, to: Date.now() + 1000, timezone: 'UTC' };
  const author = 'vk:25';
  let scope = scopeFor(storage, chat);
  const owner = () => authorWork(storage, scope, author);
  const progress = (id: number) => recapRequestStore(storage, scope, id);
  const now = Date.now();
  try {
    await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: now });
    function add(message: string, asRecap = true) {
      const row = lifecycleBackend(storage).transaction(scope, (db) => {
        const root = Number(
          db
            .prepare(
              `INSERT INTO messages(chat_id,platform_message_id,user_id,role,author_name,timestamp,text)
       VALUES(?,?,?,'user','Ира',?,'Перескажи вчерашний день')`,
            )
            .run(chat, message, author, now).lastInsertRowid,
        );
        const id = Number(
          db
            .prepare(
              `INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,owner,route_group,route_kind)
         VALUES(?,?,?,?,?,'running','worker',1,'mention')`,
            )
            .run(chat, scope.generation, root, now, now + 60000).lastInsertRowid,
        );
        return { id, root };
      });
      if (asRecap) progress(row.id).begin(row.root, period);
      return row;
    }
    const first = add('1'),
      second = add('2');
    expect(
      owner()
        .list()
        .map((r) => r.id),
    ).toEqual([first.id, second.id]);
    expect(authorWork(storage, scope, 'vk:28').remove(first.id)).toBe(false);
    expect(owner().list('99')).toHaveLength(0);
    const request = add('3', false);
    lifecycleBackend(storage).transaction(scope, (db) =>
      holdAuthorWork(db, scope, request.id, now),
    );
    const control = (reply?: string) =>
      workControls(
        storage,
        {
          scope,
          jobId: request.id,
          messageId: request.root,
          signal: new AbortController().signal,
          isCurrent: () => true,
        },
        author,
        reply,
      );
    expect(control().target).toBeUndefined();
    expect(control('1').answer({ mode: 'status' })).toContain('пересказ');
    const note = chatSummaryStore(storage, 'recap');
    const part = note.claim(scope, period, 'fragment', [first.root], [], now);
    if (part?.kind !== 'owned') throw Error();
    note.finish(scope, part.id, part.token, 'Готовая часть');
    progress(first.id).remember(part.id, 'confirmed', '', () => true);
    expect(control('1').answer({ mode: 'status' })).toContain('— 1');
    const pending = progress(first.id).part(0, 'Итог');
    expect(control('1').answer({ mode: 'control', action: 'pause' })).toContain('паузу');
    expect(() => pending.attempted()).toThrow();
    await storage.close();
    storage = await openStorage(files.path);
    scope = scopeFor(storage, chat);
    expect(owner().list('1')[0]?.paused).toBeGreaterThan(now);
    expect(control('1').answer({ mode: 'control', action: 'resume' })).toContain('Продолжаю');
    expect(control('1').answer({ mode: 'control', action: 'cancel' })).toContain('отменён');
    expect(progress(first.id).read()).toBeUndefined();
    expect(chatSummaryStore(storage, 'recap').current(scope, [part.id])).toBe(true);
    const issued = progress(second.id).part(0, 'Другой итог');
    issued.attempted();
    expect(owner().pause(second.id)).toBeUndefined();
    expect(owner().remove(second.id)).toBe(false);
    expect(progress(second.id).part(0, 'Другой итог').sendId).toBe(issued.sendId);
    issued.received('777');
    expect(progress(second.id).confirm(0, '777')).toBe(true);
  } finally {
    await storage.close();
    files.cleanup();
  }
});
