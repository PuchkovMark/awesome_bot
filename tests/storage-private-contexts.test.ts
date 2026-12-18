import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { profileFixture, alice, set } from './helpers/profile-fact-fixture';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { profileUpdateStore, profileUpdateWaitMs } from '../src/storage/profile-update-store';
import { rememberProfileUpdate } from '../src/storage/profile-update-intake';
import type { ConversationCommand } from '../src/core/context/private-conversation';
import { applyConversationCommand } from '../src/storage/private-contexts';
import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { migrate } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations';
import { documentSources } from '../src/storage/document-sources';
import { hybridHistory } from '../src/storage/hybrid-history';
import { bindPrivateWork } from '../src/storage/private-context-scope';
import { createLlmSessionId } from '../src/llm/session';
import { semanticHistoryStore } from '../src/storage/semantic-history-store';
import { topicChoices, applyTopicEdit } from '../src/storage/conversation-topics';
import { privateFixture } from './helpers/private-contexts';

test('миграция 114 оставляет только доступные сообщения своих личек и напоминания с доказуемым источником', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 113));
    db.exec(`INSERT INTO chat_connections(chat_id,generation,revision,state,established) VALUES ('vk:41',1,0,'active',1),('vk:42',2,0,'active',1),('vk:43',3,0,'uncertain',0),('vk:2000000001',4,0,'active',1);
   INSERT INTO chats(chat_id,response_mode,timezone,enabled,created_at) SELECT chat_id,'normal','UTC',1,100 FROM chat_connections;
   INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES
    ('vk:41','1','vk:41','Оля','user','Первый разговор',101),('vk:42','1','vk:42','Ира','user','Другой разговор',102),
    ('vk:43','1','vk:43','Вера','user','Отключено',103),('vk:2000000001','1','vk:41','Оля','user','Беседа',104),
    ('vk:41','2','vk:41','Оля','user','Отозвано',105);
   INSERT INTO recap_recovery_sources VALUES(5,'vk:41',1,'deleted',NULL);
   INSERT INTO personal_reminders(chat_id,generation,origin_at,text,due_at,timezone,next_at,state)
    VALUES ('vk:41',1,100,'есть источник',110,'UTC',110,'pending'),('vk:41',1,100,'другое',110,'UTC',110,'pending');
   INSERT INTO personal_reminder_inputs VALUES ('vk:41',1,'1','vk:41',1,1,0),('vk:2000000001',4,'1','vk:41',1,2,0)`);
    migrate(db);
    expect(
      db
        .prepare('SELECT message_id FROM private_context_messages ORDER BY message_id')
        .pluck()
        .all(),
    ).toEqual([1, 2]);
    expect(db.prepare('SELECT reminder_id FROM private_context_reminders').pluck().all()).toEqual([
      1,
    ]);
    expect(db.prepare('SELECT count(*) FROM messages').pluck().get()).toBe(5);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(() => migrate(db, migrations.slice(0, 113))).toThrow();
  } finally {
    db.close();
  }
});

test('журнал, темы, файлы, лексический и векторный поиск ограничены разговором до отбора', async () => {
  const f = await privateFixture();
  try {
    const { scope, store, storage } = f;
    const first = await f.append('Секретная папка', { file: 'doc41_91' });
    const assigned = f.backend.current(f.chatId);
    f.backend.transaction(scope, (db) => {
      bindPrivateWork(db, assigned, first.id);
      expect(
        applyTopicEdit(db, scope, first.id, {
          action: 'create',
          topic: 0,
          revision: 0,
          title: 'Папки',
          incoming: [{ key: 'папка', before: null, value: 'синяя', sources: [] }],
          outgoing: [],
          evidence: [],
        }),
      ).toHaveProperty('topic');
    });
    const period = { from: f.now - 1, to: f.now + 60000, timezone: 'UTC' };
    const summaries = chatSummaryStore(storage);
    const claim = summaries.claim(scope, period, 'day', [first.id], [], f.now);
    if (claim?.kind !== 'owned') throw Error();
    expect(summaries.finish(scope, claim.id, claim.token, 'Сводка о папках')).not.toBeNull();
    expect(summaries.hasComposites(scope)).toBe(true);
    const session = createLlmSessionId('synthetic', store.number);
    const initial = session(assigned);
    expect(documentSources(storage).metadata(scope, first.id)?.refs).toEqual(['doc41_91']);
    expect(await f.command({ kind: 'new', title: 'Отпуск' })).toMatchObject({
      kind: 'opened',
      number: 2,
    });
    const second = await f.append('Папка отпуска', { file: 'doc41_92' });
    const late = await f.append('Поздний ответ', { scope: assigned, bot: true });
    expect(store.number(scope)).toBe(2);
    expect(summaries.hasComposites(scope)).toBe(false);
    expect(summaries.entries(scope, period, 'day', late.id)).toEqual([]);
    expect(summaries.entries(assigned, period, 'day', late.id)).toMatchObject([
      { text: 'Сводка о папках' },
    ]);
    expect(session(scope)).not.toBe(initial);
    expect(store.current(scope, first.id)).toBe(false);
    expect(store.current(assigned, late.id)).toBe(true);
    expect(store.current(assigned, second.id)).toBe(false);
    expect(await storage.contextMessages.get(scope, first.id)).toBeNull();
    expect(documentSources(storage).metadata(scope, first.id)).toBeUndefined();
    expect((await storage.contextMessages.list(scope, { limit: 10 })).map((r) => r.id)).toEqual([
      second.id,
    ]);
    expect((await storage.contextMessages.search(scope, 'Папка', 5, 20)).map((r) => r.id)).toEqual([
      second.id,
    ]);
    expect(f.backend.transaction(scope, (db) => topicChoices(db, scope, late.id))).toHaveLength(0);
    const semantic = semanticHistoryStore(storage);
    semantic.prepare(scope, true);
    const batch = semantic.take(scope, false, f.now + 60_000)!;
    const vector = new Float32Array(384);
    vector[0] = 1;
    semantic.finish(
      scope,
      batch,
      batch.rows.map(() => vector),
    );
    const selection = { kind: 'search', query: 'папка', limit: 8, cutoffId: 999 } as const;
    expect(
      hybridHistory(storage, scope, selection, vector).hits.map((hit) => hit.message.id),
    ).toEqual([second.id]);
    await f.command({ kind: 'select', number: 1 });
    expect(session(scope)).toEqual(initial);
    expect(await storage.contextMessages.get(scope, late.id)).toMatchObject({
      text: 'Поздний ответ',
    });
    expect(f.backend.transaction(scope, (db) => topicChoices(db, scope, late.id))).toHaveLength(1);
    expect(
      hybridHistory(storage, scope, selection, vector).hits.every(
        (hit) => hit.message.id !== second.id,
      ),
    ).toBe(true);
  } finally {
    await f.storage.close();
  }
});

test('профиль, отложенная оценка и диалоговые выводы поочерёдно берут только свои источники', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(alice, [alice]);
    f.deliver(scope);
    const life = lifecycleBackend(f.storage);
    const clock = Date.now();
    const updates = profileUpdateStore(f.storage);
    async function route(action: ConversationCommand, serial: string) {
      const id = await f.message(scope, alice, serial, clock, false, 'Служебная команда');
      return life.transaction(scope, (db) => {
        db.prepare("UPDATE messages SET purpose='service_notice' WHERE id=?").run(id);
        return applyConversationCommand(db, scope, id, alice, action, clock);
      });
    }
    const first = await f.message(scope, alice, '1', clock, false, 'Мне нравятся шахматы.');
    life.transaction(scope, (db) => rememberProfileUpdate(db, scope, first, clock));
    expect(f.infer(scope, alice, first, set('interest', 'Шахматы'))).toBe('recorded');
    const visible = () => f.storage.profileFacts.read(scope, alice).facts.map((row) => row.value);
    const waiting = () =>
      updates.ready(scope, clock + profileUpdateWaitMs + 50)?.map((row) => row.id);
    expect(visible()).toEqual(['Шахматы']);
    expect(waiting()).toEqual([first]);
    await route({ kind: 'new' }, '2');
    expect(visible()).toEqual([]);
    expect(waiting()).toBeUndefined();
    const second = await f.message(scope, alice, '3', clock + 1, false, 'Занимаюсь бегом.');
    life.transaction(scope, (db) => rememberProfileUpdate(db, scope, second, clock + 1));
    expect(f.infer(scope, alice, second, set('interest', 'Бег'))).toBe('recorded');
    expect(visible()).toEqual(['Бег']);
    expect(waiting()).toEqual([second]);
    await route({ kind: 'select', number: 1 }, '4');
    expect(visible()).toEqual(['Шахматы']);
    expect(waiting()).toEqual([first]);
    const remove = await route({ kind: 'delete', number: 2 }, '5');
    if (remove.kind !== 'confirm') throw Error();
    expect(await route({ kind: 'confirm', code: remove.code }, '6')).toMatchObject({
      kind: 'deleted',
    });
    expect(visible()).toEqual(['Шахматы']);
    expect(
      life.transaction(scope, (db) => db.prepare('SELECT value FROM profile_facts').pluck().all()),
    ).toEqual(['Шахматы']);
  } finally {
    await f.close();
  }
});
