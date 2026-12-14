import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { reconcileRestore } from '../src/storage/backup-history';
import { createSnapshot, openCandidate, openExisting } from '../src/storage/database-backup';
import { openStorage } from '../src/storage/index';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { recordResearchPending, searchResearchStore } from '../src/storage/search-research-store';
import { scopeFor } from './helpers/connection-scope';
import { searchStorage } from './helpers/search-storage';

const quota = { bot: 110, chat: 110, max: 110 };
const day = 86_400_000;
const question = 'Исследуй публикации';
const pending = 'Исследование ещё идёт. Ответь «готово?»';
const provider = 'f4f41c22-41fa-4dbd-a421-743212ed6116';

test('новое поколение не наследует заказ и не отменяет незакрытый расход всего бота', async () => {
  const f = await searchStorage();
  try {
    const id = await f.append('q');
    const order = searchResearchStore(f.storage, f.scope, id, f.owner);
    expect(order.reserve(quota)).toBe('reserved');
    expect(order.confirm(provider)).toBe(true);
    await f.append('waiting', 'vk:bot', 'q', pending);
    f.transact((db) => recordResearchPending(db, f.scope, 'waiting', id));
    const life = lifecycleBackend(f.storage);
    const replacement = life.ownerDecision(life.begin(f.scope.chatId), 'new');
    expect(() => order.reserve(quota)).toThrow('stale_scope');
    const current = await f.append('reply', f.owner, 'waiting', 'готово?', replacement);
    const next = searchResearchStore(f.storage, replacement, current, f.owner);
    expect(next.followup('waiting')).toBeUndefined();
    expect(next.reserve(quota)).toBe('quota');
    expect(
      life.transaction(replacement, (db) =>
        db.prepare('SELECT * FROM search_research_requests').all(),
      ),
    ).toEqual([]);
    expect(
      life.transaction(replacement, (db) =>
        db.prepare('SELECT generation,reserved FROM search_research_charges').get(),
      ),
    ).toEqual({ generation: null, reserved: 110 });
    expect(next.reserve({ ...quota, bot: 220 })).toBe('reserved');
  } finally {
    await f.close();
  }
});

test('отмена до вызова не тратит квоту, после попытки не даёт повторить заказ или открыть результат', async () => {
  const f = await searchStorage();
  try {
    let allowed = false;
    const id = await f.append('q');
    const account = searchResearchStore(f.storage, f.scope, id, f.owner, () => allowed);
    expect(account.reserve(quota)).toBe('denied');
    expect(f.transact((db) => db.prepare('SELECT id FROM search_research_charges').all())).toEqual(
      [],
    );
    allowed = true;
    expect(account.reserve(quota)).toBe('reserved');
    allowed = false;
    expect(account.confirm(provider)).toBe(false);
    expect(account.settle(0)).toBe(false);
    expect(searchResearchStore(f.storage, f.scope, id, f.owner).reserve(quota)).toBe('duplicate');
    expect(
      f.transact((db) => db.prepare('SELECT reserved,spent FROM search_research_charges').all()),
    ).toEqual([{ reserved: 110, spent: null }]);
  } finally {
    await f.close();
  }
});

test('повторный ответ автора проверяет допуск заново, смена статуса источника не открывает старую задачу', async () => {
  const f = await searchStorage();
  try {
    const id = await f.append('q');
    const account = searchResearchStore(f.storage, f.scope, id, f.owner);
    expect(account.reserve(quota)).toBe('reserved');
    expect(account.confirm(provider)).toBe(true);
    await f.append('waiting', 'vk:bot', 'q', pending);
    f.transact((db) => recordResearchPending(db, f.scope, 'waiting', id));
    let allowed = true;
    for (const message of ['retry1', 'retry2']) {
      const current = await f.append(message, f.owner, 'waiting', 'готово?');
      const reply = searchResearchStore(f.storage, f.scope, current, f.owner, () => allowed);
      expect(reply.followup('waiting')?.providerId).toBe(provider);
      allowed = false;
      expect(reply.followup('waiting')).toBeUndefined();
      allowed = true;
    }
    f.transact((db) => {
      db.prepare("INSERT INTO recap_recovery_sources VALUES(?,?,?,'mismatch',NULL)").run(
        id,
        f.scope.chatId,
        f.scope.generation,
      );
      db.prepare("UPDATE recap_recovery_sources SET outcome='confirmed' WHERE message_id=?").run(
        id,
      );
    });
    const quote = await f.append('after', f.owner, 'waiting', 'готово?');
    expect(
      searchResearchStore(f.storage, f.scope, quote, f.owner).followup('waiting'),
    ).toBeUndefined();
    expect(account.reserve(quota)).toBe('duplicate');
    expect(
      f.transact((db) =>
        db.prepare('SELECT provider_id,answer_id FROM search_research_requests').get(),
      ),
    ).toEqual({ provider_id: null, answer_id: null });
  } finally {
    await f.close();
  }
});

test.each([false, true])(
  'восстановление учитывает новые попытки и не возвращает отозванную ссылку, расход утрачен %s',
  async (lost) => {
    const f = await searchStorage();
    const reader = openExisting(f.files.path);
    const now = Date.now();
    try {
      const id = await f.append('question');
      const order = searchResearchStore(f.storage, f.scope, id, f.owner);
      expect(order.reserve(quota)).toBe('reserved');
      expect(order.confirm(provider)).toBe(true);
      const answer = await f.append('waiting', 'vk:bot', 'question', pending);
      f.transact((db) => recordResearchPending(db, f.scope, 'waiting', id));
      const snapshot = join(f.files.directory, 'saved'),
        candidate = join(f.files.directory, 'candidate');
      await createSnapshot(reader, snapshot, 'research', now);
      expect(order.settle(16)).toBe(true);
      const next = await f.append('new');
      expect(
        searchResearchStore(f.storage, f.scope, next, f.owner).reserve({
          ...quota,
          bot: 126,
          chat: 126,
        }),
      ).toBe('reserved');
      f.transact((db) => {
        db.prepare("INSERT INTO recap_recovery_sources VALUES(?,?,?,'deleted',NULL)").run(
          answer,
          f.scope.chatId,
          f.scope.generation,
        );
        if (lost)
          db.exec(
            'DELETE FROM search_research_requests WHERE charge_id=1;DELETE FROM search_research_charges WHERE id=1',
          );
      });
      await openCandidate(snapshot, candidate, 'research', now + 1);
      const staged = openExisting(candidate, false);
      try {
        const availability = reconcileRestore(staged, reader, now + 2, 30 * day);
        expect(availability.access).toBe('full');
        expect(
          staged.prepare('SELECT reserved,spent FROM search_research_charges ORDER BY id').all(),
        ).toEqual([
          ...(lost ? [] : [{ reserved: 110, spent: 16 }]),
          { reserved: 110, spent: null },
        ]);
        expect(
          staged
            .prepare(
              'SELECT provider_id FROM search_research_requests WHERE provider_id IS NOT NULL',
            )
            .all(),
        ).toEqual([]);
        expect(staged.prepare('SELECT id FROM search_research_unverified').all()).toEqual(
          lost ? [{ id: 1 }] : [],
        );
        expect(staged.pragma('foreign_key_check')).toEqual([]);
      } finally {
        staged.close();
      }
      const restored = await openStorage(candidate);
      try {
        const scope = scopeFor(restored, f.scope.chatId);
        if (!lost)
          expect(searchResearchStore(restored, scope, id, f.owner).reserve(quota)).toBe(
            'duplicate',
          );
        const latest = await restored.messages.append(scope, {
          chatId: scope.chatId,
          role: 'user',
          messageId: 'next',
          userId: f.owner,
          timestamp: Date.now(),
          text: question,
          authorName: '',
        });
        const check = searchResearchStore(restored, scope, latest.id, f.owner);
        expect(check.reserve(quota)).toBe(lost ? 'denied' : 'quota');
        expect(check.reserve({ ...quota, bot: 1000, chat: 1000 })).toBe(
          lost ? 'denied' : 'reserved',
        );
      } finally {
        await restored.close();
      }
    } finally {
      reader.close();
      await f.close();
    }
  },
);

test('незакрытая попытка не повторяется после потери ответа, перезапуска и смены суток UTC', async () => {
  const f = await searchStorage();
  const now = Date.UTC(2026, 11, 14, 23, 59, 59);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const id = await f.append('q', f.owner, undefined, question);
    const store = searchResearchStore(f.storage, f.scope, id, f.owner);
    expect(store.reserve({ ...quota, chat: 0 })).toBe('denied');
    expect(store.reserve({ ...quota, max: NaN })).toBe('denied');
    expect(store.reserve({ ...quota, bot: 109 })).toBe('quota');
    expect(store.reserve(quota)).toBe('reserved');
    expect(store.reserve(quota)).toBe('duplicate');
    expect(store.settle(0)).toBe(false);
    await f.reopen();
    clock.mockReturnValue(now + 1_000);
    const duplicate = searchResearchStore(f.storage, f.scope, id, f.owner);
    expect(duplicate.reserve(quota)).toBe('duplicate');
    expect(duplicate.confirm(provider)).toBe(false);
    const next = searchResearchStore(f.storage, f.scope, await f.append('new'), f.owner);
    expect(next.reserve(quota)).toBe('quota');
    expect(next.reserve({ ...quota, bot: 220 })).toBe('quota');
    f.transact((db) => db.prepare('DELETE FROM messages WHERE id=?').run(id));
    expect(next.reserve(quota)).toBe('quota');
    expect(f.transact((db) => db.prepare('SELECT * FROM search_research_requests').all())).toEqual(
      [],
    );
    expect(
      f.transact((db) => db.prepare('SELECT reserved,spent FROM search_research_charges').all()),
    ).toEqual([{ reserved: 110, spent: null }]);
  } finally {
    clock.mockRestore();
    await f.close();
  }
});

test('два соединения не расходуют последнюю квоту дважды, расчёт фиксируется один раз', async () => {
  const f = await searchStorage();
  const second = await openStorage(f.files.path);
  const now = Date.UTC(2026, 11, 15);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  try {
    const id = await f.append('q');
    const order = searchResearchStore(f.storage, f.scope, id, f.owner);
    const anotherScope = scopeFor(second, f.scope.chatId);
    const concurrent = searchResearchStore(second, anotherScope, await f.append('second'), f.owner);
    const otherScope = scopeFor(second, 'vk:other');
    const otherId = (
      await second.messages.append(otherScope, {
        messageId: 'q',
        chatId: 'vk:other',
        role: 'user',
        userId: f.owner,
        authorName: '',
        text: question,
        timestamp: now,
      })
    ).id;
    const other = searchResearchStore(second, otherScope, otherId, f.owner);
    expect(searchResearchStore(second, otherScope, id, f.owner).reserve(quota)).toBe('denied');
    expect(searchResearchStore(second, anotherScope, id, 'vk:eve').reserve(quota)).toBe('denied');
    expect(order.reserve(quota)).toBe('reserved');
    expect(concurrent.reserve(quota)).toBe('quota');
    expect(other.reserve(quota)).toBe('quota');
    expect(other.reserve({ ...quota, bot: 220 })).toBe('reserved');
    expect(order.confirm('../invalid')).toBe(false);
    expect(order.confirm(provider)).toBe(true);
    expect(order.confirm('second')).toBe(false);
    expect(other.confirm(provider)).toBe(false);
    expect(other.confirm('other')).toBe(true);
    expect(order.settle(-1)).toBe(false);
    expect(order.settle(12)).toBe(true);
    expect(order.settle(12)).toBe(true);
    expect(order.settle(8)).toBe(false);
    expect(other.settle(8)).toBe(true);
    expect(concurrent.reserve({ ...quota, bot: 130, chat: 121 })).toBe('quota');
    expect(concurrent.reserve({ ...quota, bot: 129, chat: 122 })).toBe('quota');
    clock.mockReturnValue(now + day);
    expect(concurrent.reserve(quota)).toBe('reserved');
  } finally {
    clock.mockRestore();
    await second.close();
    await f.close();
  }
});

test('только ответ автора на доставленное ожидание запрашивает статус той же задачи после перезапуска', async () => {
  const f = await searchStorage();
  try {
    const id = await f.append('q');
    const order = searchResearchStore(f.storage, f.scope, id, f.owner);
    expect(order.reserve(quota)).toBe('reserved');
    expect(order.confirm(provider)).toBe(true);
    const answer = await f.append('ready', 'vk:bot', 'q', pending);
    const reply = await f.append('r', f.owner, 'ready', 'готово?');
    expect(
      searchResearchStore(f.storage, f.scope, reply, f.owner).followup('ready'),
    ).toBeUndefined();
    f.transact((db) => recordResearchPending(db, f.scope, 'ready', id));
    await f.reopen();
    const wrong = await f.append('wrong', 'vk:eve', 'ready', 'готово?');
    expect(
      searchResearchStore(f.storage, f.scope, wrong, 'vk:eve').followup('ready'),
    ).toBeUndefined();
    expect(
      searchResearchStore(f.storage, f.scope, wrong, f.owner).followup('ready'),
    ).toBeUndefined();
    const noQuote = await f.append('noquote');
    expect(
      searchResearchStore(f.storage, f.scope, noQuote, f.owner).followup('ready'),
    ).toBeUndefined();
    const current = searchResearchStore(f.storage, f.scope, reply, f.owner);
    expect(current.followup(provider)).toBeUndefined();
    expect(current.followup()).toBeUndefined();
    const linked = current.followup('ready');
    expect(linked).toMatchObject({ providerId: provider, ids: [answer, id] });
    expect(linked?.settle(41)).toBe(true);
    f.transact((db) => db.prepare('DELETE FROM messages WHERE id=?').run(answer));
    expect(current.followup('ready')).toBeUndefined();
    expect(
      f.transact((db) =>
        db.prepare('SELECT provider_id,answer_id FROM search_research_requests').get(),
      ),
    ).toEqual({ provider_id: null, answer_id: null });
    expect(searchResearchStore(f.storage, f.scope, id, f.owner).reserve(quota)).toBe('duplicate');
    expect(
      f.transact((db) => db.prepare('SELECT spent FROM search_research_charges').all()),
    ).toEqual([{ spent: 41 }]);
  } finally {
    await f.close();
  }
});

test('отзыв источника закрывает привязку к заказу, не освобождая неподтверждённый расход', async () => {
  const f = await searchStorage();
  try {
    const source = await f.append('prior', 'vk:other');
    const id = await f.append('q');
    const order = searchResearchStore(f.storage, f.scope, id, f.owner);
    expect(order.reserve(quota)).toBe('reserved');
    expect(order.confirm(provider)).toBe(true);
    const answer = await f.append('ready', 'vk:bot', 'q', pending);
    const reply = await f.append('r', f.owner, 'ready', 'готово?');
    f.transact((db) => {
      db.prepare('INSERT INTO personal_answer_sources VALUES(?,?)').run(answer, source);
      recordResearchPending(db, f.scope, 'ready', id);
    });
    const current = searchResearchStore(f.storage, f.scope, reply, f.owner);
    expect(current.followup('ready')?.ids).toEqual([answer, id, source]);
    f.transact((db) =>
      db
        .prepare("INSERT INTO recap_recovery_sources VALUES(?,?,?,'deleted',NULL)")
        .run(source, f.scope.chatId, f.scope.generation),
    );
    expect(current.followup('ready')).toBeUndefined();
    expect(current.reserve(quota)).toBe('quota');
    expect(
      f.transact((db) => db.prepare('SELECT provider_id FROM search_research_requests').get()),
    ).toEqual({ provider_id: null });
    expect(f.transact((db) => db.pragma('foreign_key_check'))).toEqual([]);
  } finally {
    await f.close();
  }
});
