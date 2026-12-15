import Database from 'better-sqlite3';
import { reconcileRestoredWork } from '../src/storage/restore-work';
import { expect, test } from 'vitest';
import {
  readShownSelection,
  recordShownSelection,
  type ShownItem,
} from '../src/storage/shown-selections';
import { searchStorage } from './helpers/search-storage';
import { scopeFor } from './helpers/connection-scope';

for (const kind of ['news', 'place', 'event', 'attachment'] as const) {
  test.each(['автор', 'цитата', 'неоднозначность', 'удаление', 'утрата квитанции'])(
    '%s, подборка ' + kind,
    async (mode) => {
      const f = await searchStorage();
      try {
        const list = async (key: string, author = f.owner) => {
          const question = await f.append(key + 'q', author);
          const item = (position: number): ShownItem => ({
            kind,
            name: key + position,
            itemId: key + position,
            position,
            sourceId: question,
          });
          for (const pos of [2, 1]) {
            const id = key + pos;
            if (mode === 'утрата квитанции' && pos === 2) continue;
            await f.append(id, 'vk:bot', key + 'q', id);
            f.transact((db) => {
              recordShownSelection(db, f.scope, id, question, [item(pos)]);
              recordShownSelection(db, f.scope, id, question, [{ ...item(pos), name: 'подмена' }]);
            });
          }
        };
        await list('A');
        await list('B', 'vk:bob');
        if (mode === 'неоднозначность' || mode === 'цитата') await list('C');
        await f.reopen();
        const neighbor = scopeFor(f.storage, 'vk:other');
        const other = await f.append('n', f.owner, undefined, 'Второй', neighbor);
        expect(readShownSelection(f.storage, neighbor, other, f.owner)).toBeUndefined();
        const reply = mode === 'цитата' ? 'A1' : undefined;
        const user = reply ? 'vk:bob' : f.owner;
        const id = await f.append('last', user, reply, 'Сколько стоит второй?');
        if (mode === 'удаление')
          f.transact((db) =>
            db.prepare("DELETE FROM messages WHERE platform_message_id='Aq'").run(),
          );
        const saved = readShownSelection(f.storage, f.scope, id, user, reply);
        if (mode === 'неоднозначность' || mode === 'удаление') expect(saved).toBeUndefined();
        else {
          expect(saved?.items.map((x) => x.name)).toEqual(
            mode === 'утрата квитанции' ? ['A1'] : ['A1', 'A2'],
          );
          expect(saved?.items.find((it) => it.position === 2)?.itemId).toBe(
            mode === 'утрата квитанции' ? undefined : 'A2',
          );
        }
        expect(readShownSelection(f.storage, f.scope, id, user, 'B2')).toBeUndefined();
      } finally {
        await f.close();
      }
    },
  );
}

test('архив не возвращает отозванную подборку, согласие и уже исполненную доставку', async () => {
  const f = await searchStorage();
  try {
    const id = await f.append('question');
    await f.append('answer', 'vk:bot', 'question');
    f.transact((db) => {
      recordShownSelection(db, f.scope, 'answer', id, [
        { kind: 'news', name: 'Источник', position: 1, itemId: 'item', sourceId: id },
      ]);
      const args = { chat: f.scope.chatId, g: f.scope.generation, author: f.owner };
      db.prepare(
        "INSERT INTO reminder_destinations VALUES (@chat,@g,@author,'q',1,'digest','prompt','{}',90)",
      ).run(args);
      db.prepare(
        "INSERT INTO group_reminders(chat_id,generation,author_id,origin_event,origin_at,state,text,due_at,send_id,personal_reply,request_digest) VALUES (@chat,@g,@author,'q',1,'pending','забрать билет',500,100,'q','digest')",
      ).run(args);
    });
    const newer = new Database(f.files.path, { readonly: true });
    const file = f.files.path + '.snapshot';
    try {
      await newer.backup(file);
      const archived = new Database(file);
      try {
        archived.transaction(() => reconcileRestoredWork(archived, newer, 100))();
        const count = (table: string) =>
          archived
            .prepare('SELECT count(*) FROM ' + table)
            .pluck()
            .get();
        expect(count('reminder_destinations')).toBe(0);
        expect(count('group_reminders')).toBe(1);
        expect(count('shown_selections')).toBe(1);
        f.transact((db) =>
          db.exec(
            "DELETE FROM shown_selections; UPDATE group_reminders SET state='delivered',attempted_at=250;",
          ),
        );
        archived.transaction(() => reconcileRestoredWork(archived, newer, 300))();
        expect(count('group_reminders')).toBe(0);
        expect(count('shown_selections')).toBe(0);
        expect(archived.pragma('foreign_key_check')).toEqual([]);
      } finally {
        archived.close();
      }
    } finally {
      newer.close();
    }
  } finally {
    await f.close();
  }
});
