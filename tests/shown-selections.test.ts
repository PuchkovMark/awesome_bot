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

test.each(['доставлено', 'другое согласие'])(
  'архив не возвращает отозванную подборку, согласие и уже исполненную доставку — %s',
  async (mode) => {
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
          "INSERT INTO group_reminders(chat_id,generation,author_id,origin_event,origin_at,state,text,due_at,send_id,personal_reply,request_digest,reply_sources) VALUES (@chat,@g,@author,'q',1,'pending','забрать билет',500,100,'q','digest',@refs)",
        ).run({ ...args, refs: JSON.stringify([{ messageId: 'consent', digest: 'digest' }]) });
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
              'DELETE FROM shown_selections; ' +
                (mode === 'доставлено'
                  ? "UPDATE group_reminders SET state='delivered',attempted_at=250;"
                  : "UPDATE group_reminders SET reply_sources=json_set(reply_sources,'$[0].messageId','other');"),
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
  },
);

test.each(['скрытие', 'удаление', 'изменение'])(
  'отзыв согласия удаляет черновик и персональную групповую доставку — %s',
  async (mode) => {
    const f = await searchStorage();
    try {
      const reply = await f.append('consent');
      const other = scopeFor(f.storage, 'vk:other');
      f.transact((db) => {
        const replies = [{ messageId: 'consent', digest: 'digest' }];
        for (const scope of [f.scope, other]) {
          const args = { chat: scope.chatId, g: scope.generation, author: f.owner };
          db.prepare(
            "INSERT INTO reminder_destinations VALUES (@chat,@g,@author,'draft',1,'digest','prompt',@data,90)",
          ).run({ ...args, data: JSON.stringify({ replies }) });
          db.prepare(
            "INSERT INTO group_reminders(chat_id,generation,author_id,origin_event,origin_at,state,text,due_at,send_id,personal_reply,request_digest,reply_sources) VALUES (@chat,@g,@author,'q',1,'pending','забрать билет',500,@send,'q','digest',@refs)",
          ).run({ ...args, send: scope === f.scope ? 100 : 101, refs: JSON.stringify(replies) });
        }
        if (mode === 'скрытие') {
          db.prepare(
            "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES('code',?,?,?,'e',1)",
          ).run(f.scope.chatId, f.scope.generation, f.owner);
          db.prepare("INSERT INTO personal_hidden_messages VALUES(?,'code',0)").run(reply);
        } else if (mode === 'удаление') db.prepare('DELETE FROM messages WHERE id=?').run(reply);
        else db.prepare("UPDATE messages SET text='нет' WHERE id=?").run(reply);
        for (const table of ['reminder_destinations', 'group_reminders'])
          expect(
            db
              .prepare('SELECT chat_id FROM ' + table)
              .pluck()
              .all(),
          ).toEqual([other.chatId]);
      });
    } finally {
      await f.close();
    }
  },
);
