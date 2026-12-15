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
