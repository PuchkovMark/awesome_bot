/** Через stdin в тестовом penek. Все файлы создаём с нуля, шлюз и часы подменены. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
// При передаче через stdin import.meta.url указывает на рабочий каталог образа.
const fromImage = (path) => import(new URL(path, import.meta.url).href);
const { createGroupReminderHandlers } = await fromImage('./dist/app/group-reminders.js');
const { openStorage } = await fromImage('./dist/storage/index.js');
const { lifecycleBackend } = await fromImage('./dist/storage/lifecycle-store.js');
const { migrate, verifyMigrationHistory } = await fromImage('./dist/storage/migrate.js');
const { migrations } = await fromImage('./dist/storage/migrations/index.js');
const { reminderStore } = await fromImage('./dist/storage/reminder-store.js');
const { reconcileRestoredWork } = await fromImage('./dist/storage/restore-work.js');
const { readShownSelection, recordShownSelection } = await fromImage(
  './dist/storage/shown-selections.js',
);
const { readProductSelection, recordProductSelection, recordWebSources } = await fromImage(
  './dist/storage/web-answer-sources.js',
);

const old = migrations.slice(0, 105);
const chat = 'vk:2000000186';
const author = 'vk:41';
const bot = 'vk:-42';
const origin = Date.UTC(2026, 11, 15, 10);
const dueAt = origin + 20 * 60_000;
const products = {
  query: 'книги',
  items: [
    { title: 'Том 1', url: 'https://shop.example/1' },
    { title: 'Том 2', url: 'https://shop.example/2' },
  ],
};
const digest = (text) => createHash('sha256').update(text).digest('hex');

function seed(db) {
  migrate(db, old);
  db.exec(`UPDATE lifecycle_clock SET value=1 WHERE singleton=1;
    INSERT INTO chat_connections(chat_id,generation,revision,state,established) VALUES ('${chat}',1,1,'active',1);
    INSERT INTO chats(chat_id,response_mode,timezone,enabled,created_at) VALUES ('${chat}','normal','Europe/Moscow',1,1);
    INSERT INTO group_reminders(chat_id,generation,author_id,origin_event,origin_at,state,text,due_at,timezone,send_id)
    VALUES ('${chat}',1,'vk:41','old',1,'pending','Общий сбор',${origin + 86_400_000},'Europe/Moscow',0);
    INSERT INTO group_reminder_inputs VALUES ('${chat}',1,'old',1);`);
  const insert =
    db.prepare(`INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
    VALUES(?,?,?,'',?,?,?)`);
  const question = insert.run(
    chat,
    '1',
    author,
    'user',
    products.query,
    origin - 3000,
  ).lastInsertRowid;
  const urls = products.items.map((item) => item.url);
  insert.run(chat, '2', bot, 'assistant', urls.join('\n'), origin - 2000);
  const scope = { chatId: chat, generation: 1 };
  recordWebSources(db, scope, '2', question, urls);
  recordProductSelection(db, scope, '2', question, products);
}

function checkLegacy(db, schema) {
  assert.equal(verifyMigrationHistory(db, schema), schema.length);
  assert.deepEqual(
    JSON.parse(db.prepare('SELECT selection FROM web_product_lists').pluck().get()),
    products,
  );
  assert.deepEqual(
    db.prepare(`SELECT state,text,due_at FROM group_reminders WHERE origin_event='old'`).get(),
    { state: 'pending', text: 'Общий сбор', due_at: origin + 86_400_000 },
  );
  assert.deepEqual(db.pragma('foreign_key_check'), []);
}

const request = 'Напомни мне через 20 минут забрать билет на второе событие';
const personal = { messageId: '5', author, digest: digest(request) };
const consent = { messageId: '7', digest: digest('да') };
async function accept(storage) {
  const lifecycle = lifecycleBackend(storage);
  const scope = lifecycle.current(chat);
  const tx = (fn) => lifecycle.transaction(scope, fn);
  tx((db) => checkLegacy(db, migrations));
  const append = async (messageId, userId, text, replyToMessageId, target = scope) =>
    (
      await storage.messages.append(target, {
        chatId: target.chatId,
        userId,
        role: userId === bot ? 'assistant' : 'user',
        timestamp: origin,
        messageId,
        authorName: '',
        text,
        ...(replyToMessageId && { replyToMessageId }),
      })
    ).id;
  const question = await append('3', author, 'Что в афише?');
  assert.deepEqual(readProductSelection(storage, scope, question, author)?.selection, products);
  await append('4', bot, '1. Спектакль\n2. Балет', '3');
  const events = ['Спектакль', 'Балет'].map((name, index) => ({
    kind: 'event',
    name,
    itemId: 'event-' + index,
    position: index + 1,
    sourceId: question,
  }));
  tx((db) => recordShownSelection(db, scope, '4', question, events));
  const followup = await append('5', author, request, '4');
  const other = lifecycle.apply(lifecycle.begin('vk:2000000187'), {
    confidence: 'confirmed',
    bot: 'present',
  }).scope;
  const foreign = await append('5', author, request, '4', other);
  assert.equal(readShownSelection(storage, other, foreign, author, '4'), undefined);
  await append('6', bot, 'Напомнить вам здесь?', '5');
  const group = reminderStore(storage).group;
  const fields = { text: 'Забрать билет на балет', dueAt, timezone: 'Europe/Moscow' };
  assert.equal(group.offer(scope, author, '5', origin, personal.digest, fields, origin), true);
  assert.equal(group.prompt(scope, '5', '6', origin), true);
  assert.equal(group.destination(scope, 'vk:99', '6', origin), undefined);
  assert.equal(group.destination(other, author, '6', origin), undefined);
  assert.deepEqual(group.destination(scope, author, '6', origin).fields, fields);
  assert.equal(
    tx((db) =>
      db
        .prepare('SELECT count(*) FROM group_reminders WHERE personal_reply IS NOT NULL')
        .pluck()
        .get(),
    ),
    0,
  );
  await append('7', author, 'да', '6');
  const save = () =>
    group.save(scope, author, '5', origin, fields, origin, 10, undefined, {
      prompt: '6',
      digest: personal.digest,
      replies: [consent],
    });
  assert.equal(save().kind, 'saved');
  assert.equal(save().kind, 'replay');
  assert.equal(group.destination(scope, author, '6', origin), undefined);
  return followup;
}

async function probe(path, receipt) {
  let storage = await openStorage(path);
  const tx = (fn) => {
    const life = lifecycleBackend(storage);
    return life.transaction(life.current(chat), fn);
  };
  let sends = 0;
  let confirmations = 0;
  // После принятия поручения нет ни поставщика афиши, ни доступа к VK.
  const due = () =>
    createGroupReminderHandlers({
      storage,
      signal: new AbortController().signal,
      limit: 10,
      lifecycle: {
        admissionScope: (id) => lifecycleBackend(storage).current(id),
        isAdmissionCurrent: (scope) => scope.chatId === chat && scope.generation === 1,
      },
      authorized: async () => false,
      personalAllowed: async (scope, user) => scope.chatId === chat && user === author,
      channel: {
        checkReminderSource: async (id, messageId, guard, user, hash) =>
          id === chat &&
          user === author &&
          messageId === consent.messageId &&
          hash === consent.digest &&
          guard.isCurrent(),
        sendGroupReminder: async (scope, text, sendId, record, guard, target) => {
          assert.equal(scope.chatId, chat);
          assert.equal(text, 'Напоминаю вам. Забрать билет на балет');
          assert.deepEqual(target, personal);
          assert.ok(Number.isSafeInteger(sendId) && sendId > 0);
          assert.ok(await guard.allow());
          assert.equal(guard.beforeSend(), true);
          sends++;
          if (receipt) record('8');
          throw new Error('разрыв после отправки');
        },
        confirmGroupReminder: async (id, text, received, at, guard, target) => {
          confirmations++;
          assert.equal(id, chat);
          assert.equal(received, '8');
          assert.equal(at, dueAt);
          assert.equal(text, 'Напоминаю вам. Забрать билет на балет');
          assert.ok(guard.isCurrent());
          assert.deepEqual(target, personal);
          return true;
        },
      },
    }).due();
  const clock = Date.now;
  try {
    Date.now = () => origin;
    const followup = await accept(storage);
    await storage.close();
    storage = await openStorage(path);
    const scope = lifecycleBackend(storage).current(chat);
    const list = readShownSelection(storage, scope, followup, author, '4');
    assert.deepEqual(
      list.items.map((it) => it.name),
      ['Спектакль', 'Балет'],
    );
    const snapshot = new Database(path, { readonly: true });
    try {
      await snapshot.backup(path + '.saved');
    } finally {
      snapshot.close();
    }
    Date.now = () => dueAt - 1;
    assert.equal(await due(), false);
    Date.now = () => dueAt;
    await assert.rejects(due(), /разрыв после отправки/);
    await storage.close();
    storage = await openStorage(path);
    Date.now = () => dueAt + 91_000;
    assert.equal(await due(), true);
    assert.equal(await due(), false);
    const state = tx((db) =>
      db
        .prepare('SELECT state FROM group_reminders WHERE personal_reply IS NOT NULL')
        .pluck()
        .get(),
    );
    assert.equal(state, receipt ? 'delivered' : 'unknown');
    assert.equal(sends, 1);
    assert.equal(confirmations, receipt ? 1 : 0);
    tx((db) => db.exec('DELETE FROM shown_selections'));
    const archived = new Database(path + '.saved');
    try {
      assert.equal(archived.prepare('SELECT count(*) FROM shown_selections').pluck().get(), 1);
      assert.equal(archived.prepare('SELECT count(*) FROM reminder_destinations').pluck().get(), 1);
      assert.equal(
        archived
          .prepare("SELECT state FROM group_reminders WHERE personal_reply='5'")
          .pluck()
          .get(),
        'pending',
      );
      tx((newer) =>
        archived.transaction(() => reconcileRestoredWork(archived, newer, Date.now()))(),
      );
      checkLegacy(archived, migrations);
      assert.equal(archived.prepare('SELECT count(*) FROM group_reminders').pluck().get(), 1);
      assert.equal(archived.prepare('SELECT count(*) FROM shown_selections').pluck().get(), 0);
      assert.equal(archived.prepare('SELECT count(*) FROM reminder_destinations').pluck().get(), 0);
    } finally {
      archived.close();
    }
    return { state, sends, confirmations };
  } finally {
    Date.now = clock;
    await storage.close();
  }
}

const dir = mkdtempSync('/tmp/penek-186-');
try {
  const base = join(dir, 'old.sqlite');
  const saved = join(dir, 'receipt.sqlite');
  const lost = join(dir, 'lost.sqlite');
  const original = new Database(base);
  try {
    seed(original);
    checkLegacy(original, old);
    await original.backup(saved);
    await original.backup(lost);
  } finally {
    original.close();
  }
  const withReceipt = await probe(saved, true);
  const withoutReceipt = await probe(lost, false);
  const rollback = new Database(base, { readonly: true });
  try {
    checkLegacy(rollback, old);
  } finally {
    rollback.close();
  }
  console.log(
    JSON.stringify({
      from: old.length,
      to: migrations.length,
      withReceipt,
      withoutReceipt,
      originalSchemaPreserved: true,
      archivedWorkRemoved: true,
    }),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
