import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { searchStorage } from './helpers/search-storage';
import { scopeFor } from './helpers/connection-scope';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { personalDataStore } from '../src/storage/personal-data-store';
import { acceptVote, readPoll, reservePoll, settlePoll } from '../src/storage/chat-polls';
import { openRequest } from '../src/core/message-router/chat-polls';
import {
  consumePin,
  pinMessage,
  readPinRequest,
  recordPinRequest,
} from '../src/storage/pin-requests';
import { recordOrdinaryReply } from '../src/storage/ordinary-replies';
import { recordReplyCard } from '../src/storage/reply-cards';
import { startReplyAction } from '../src/storage/reply-actions';
import { revokeArchivedActions } from '../src/storage/restore-actions';

const tables = [
  'message_attachments',
  'chat_polls',
  'chat_poll_votes',
  'chat_poll_events',
  'pin_requests',
  'ordinary_replies',
  'reply_actions',
  'reply_cards',
];
type Fixture = Awaited<ReturnType<typeof searchStorage>>;
const actor = 'vk:44';
async function seed(f: Fixture) {
  const scope = f.scope;
  const source = (
    await f.storage.messages.append(scope, {
      chatId: scope.chatId,
      userId: f.owner,
      role: 'user',
      isGroupChat: true,
      senderBot: false,
      messageId: '1',
      authorName: '',
      timestamp: Date.now(),
      text: 'План',
      attachmentCount: 1,
      attachmentMetadata: [{ kind: 'doc', position: 1, name: 'План.pdf', reference: '1:2' }],
    })
  ).id;
  const question = await f.append('2');
  const definition = { title: 'Время?', options: ['12', '13'], deadline: null, buttons: true };
  const publish = openRequest(scope, question, f.owner, '2', definition);
  await f.append('3', 'vk:bot', '2', publish.text);
  const pin = await f.append('4');
  await f.append('5', 'vk:bot', '4', 'Закрепить план?');
  const ordinary = await f.append('6', 'vk:bot', '2', 'Сбор в 18:00.');
  const pending = await f.append('7', 'vk:other');
  await f.append('8', 'vk:bot', '1', 'Два кафе');
  f.transact((db) => {
    expect(reservePoll(db, scope, question, definition, { request: publish })).toBe(true);
    expect(
      settlePoll(db, scope, question, publish, { status: 'confirmed', messageId: '3', version: 1 }),
    ).toBe(true);
    expect(
      acceptVote(db, scope, question, {
        userId: actor,
        index: 1,
        sequence: 1,
        eventId: 'private-event',
      }),
    ).toBe(true);
    recordPinRequest(
      db,
      scope,
      {
        question: pin,
        operation: 'pin',
        buttons: true,
        target: pinMessage(db, scope, '1')!,
        previous: null,
        until: Date.now() + 60_000,
      },
      '5',
    );
    expect(consumePin(db, scope, readPinRequest(db, scope, '5')!, actor, 'confirming')).toBe(true);
    recordOrdinaryReply(db, scope, '6', 'vk:bot');
    expect(
      startReplyAction(db, scope, {
        operation: 'attachments',
        question: pending,
        target: pending,
        ids: [source],
        text: 'План',
        request: {
          kind: 'publish',
          purpose: 'reply',
          target: '7',
          text: 'План',
          id: 'pending-7',
          attachments: [{ messageId: '1', position: 1, reference: '1:2', kind: 'doc' }],
        },
      }),
    ).toBe(true);
    recordReplyCard(db, scope, '8', source, 'Два кафе', {
      buttons: true,
      until: Date.now() + 60_000,
      items: [
        { kind: 'place', itemId: 'a', name: 'Альфа', position: 1 },
        { kind: 'place', itemId: 'b', name: 'Бета', position: 2 },
      ],
    });
    for (const name of tables)
      expect(
        db
          .prepare('SELECT count(*) FROM ' + name)
          .pluck()
          .get(),
        name,
      ).toBe(1);
  });
  return { source, question, ordinary };
}

test('у проголосовавшего без реплик есть личная выгрузка и удаление только своего голоса и временного согласия', async () => {
  const f = await searchStorage();
  try {
    const { question } = await seed(f);
    const privacy = personalDataStore(f.storage);
    expect(privacy.hasData(f.scope, actor)).toBe(true);
    expect(privacy.hasData(scopeFor(f.storage, 'vk:other'), actor)).toBe(false);
    const at = Date.now();
    const report = privacy.export(f.scope, actor, at);
    expect(report.pollVotes).toEqual([{ poll: '3', option: 1 }]);
    expect(report.pendingPinChanges).toEqual([{ operation: 'pin', state: 'confirming' }]);
    expect(report.attachments).toEqual([]);
    expect(JSON.stringify(report)).not.toContain('private-event');
    expect(privacy.export(f.scope, f.owner, at).attachments).toEqual([
      { message: '1', position: 1, kind: 'doc', name: 'План.pdf' },
    ]);
    const receipt = privacy.requestDeletion(f.scope, actor, 'forget', at);
    expect(privacy.confirmDeletion(f.scope, actor, receipt.code, at)).toBe(true);
    f.transact((db) => {
      expect(readPoll(db, f.scope, question)?.counts).toEqual([0, 0]);
      expect(db.prepare('SELECT * FROM pin_requests').all()).toEqual([]);
      expect(db.prepare('SELECT * FROM message_attachments').all()).toHaveLength(1);
    });
    const own = privacy.requestDeletion(f.scope, f.owner, 'forget-2', at);
    expect(privacy.confirmDeletion(f.scope, f.owner, own.code, at)).toBe(true);
    f.transact((db) => {
      for (const name of [
        'chat_poll_events',
        'message_attachments',
        'reply_actions',
        'chat_polls',
        'reply_cards',
      ])
        expect(db.prepare('SELECT * FROM ' + name).all(), name).toEqual([]);
    });
  } finally {
    await f.close();
  }
});
test('архивная копия не восстанавливает старый текст, кнопки и полномочия на публикацию', async () => {
  const f = await searchStorage();
  try {
    const { ordinary } = await seed(f);
    const newer = new Database(f.files.path, { readonly: true });
    try {
      const file = f.files.path + '.snapshot';
      await newer.backup(file);
      f.transact((db) =>
        db.prepare("UPDATE messages SET text='Сбор в 19:00.' WHERE id=?").run(ordinary),
      );
      const staged = new Database(file);
      try {
        staged.transaction(() => revokeArchivedActions(staged, newer))();
        for (const name of tables.filter((name) => name !== 'message_attachments'))
          expect(staged.prepare('SELECT * FROM ' + name).all(), name).toEqual([]);
        expect(
          staged.prepare('SELECT text FROM personal_visible_messages WHERE id=?').get(ordinary),
        ).toBeUndefined();
        expect(staged.pragma('foreign_key_check')).toEqual([]);
      } finally {
        staged.close();
      }
    } finally {
      newer.close();
    }
  } finally {
    await f.close();
  }
});
test('удаление беседы убирает голос, событие, метаданные, закреп и незавершённые действия', async () => {
  const f = await searchStorage();
  try {
    await seed(f);
    const lifecycle = lifecycleBackend(f.storage);
    lifecycle.ownerDelete(lifecycle.begin(f.scope.chatId), f.scope.generation);
    const db = new Database(f.files.path, { readonly: true });
    try {
      for (const table of tables)
        expect(db.prepare('SELECT * FROM ' + table).all(), table).toEqual([]);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  } finally {
    await f.close();
  }
});
