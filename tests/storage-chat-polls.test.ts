import { expect, test } from 'vitest';
import {
  acceptVote,
  closePoll,
  readPoll,
  reservePoll,
  settlePoll,
  stagePollUpdate,
  stagePollDeadline,
} from '../src/storage/chat-polls';
import { openRequest, updateRequest } from '../src/core/message-router/chat-polls';
import { searchStorage } from './helpers/search-storage';

type Fixture = Awaited<ReturnType<typeof searchStorage>>;
async function seed(f: Fixture, deadline: number | null) {
  const id = await f.append('1');
  const definition = { title: 'Во сколько?', options: ['12', '13', '14'], deadline, buttons: true };
  const request = openRequest(f.scope, id, f.owner, '1', definition);
  f.transact((db) => expect(reservePoll(db, f.scope, id, definition, { request })).toBe(true));
  await f.append('2', 'vk:bot', '1', request.text);
  f.transact((db) =>
    expect(
      settlePoll(db, f.scope, id, request, { status: 'confirmed', messageId: '2', version: 1 }),
    ).toBe(true),
  );
  return id;
}

test('срок действует даже после простоя. Отложенная квитанция не запускает повторную правку', async () => {
  const f = await searchStorage();
  try {
    const deadline = Date.now() + 3_600_000;
    const id = await seed(f, deadline);
    const event = { userId: f.owner, index: 1, sequence: 1, eventId: 'event' };
    f.transact((db) => {
      expect(acceptVote(db, f.scope, id, event, deadline - 1000)).toBe(true);
      expect(
        acceptVote(
          db,
          f.scope,
          id,
          { ...event, index: 3, eventId: 'later', sequence: 2 },
          deadline - 100,
        ),
      ).toBe(true);
      expect(acceptVote(db, f.scope, id, { ...event, sequence: 3 }, deadline - 50)).toBe(false);
    });
    await f.reopen();
    f.transact((db) => {
      expect(
        acceptVote(db, f.scope, id, { ...event, eventId: 'late', sequence: 3 }, deadline),
      ).toBe(false);
      expect(closePoll(db, f.scope, id, deadline)).toBe(true);
      expect(closePoll(db, f.scope, id, deadline, true)).toBe(false);
      const closed = readPoll(db, f.scope, id)!;
      expect(closed.counts).toEqual([0, 0, 1]);
      const request = updateRequest(f.scope, closed);
      expect(stagePollUpdate(db, f.scope, closed, request)).toBe(true);
      expect(settlePoll(db, f.scope, id, request, { status: 'unknown' })).toBe(false);
    });
    await f.reopen();
    f.transact((db) => {
      const poll = readPoll(db, f.scope, id)!;
      const request = poll.pending!;
      expect(stagePollUpdate(db, f.scope, poll, request)).toBe(false);
      expect(
        settlePoll(
          db,
          f.scope,
          id,
          { ...request, id: 'другой' },
          { status: 'confirmed', messageId: '2', version: 2 },
        ),
      ).toBe(false);
      expect(
        settlePoll(db, f.scope, id, request, { status: 'confirmed', messageId: '2', version: 2 }),
      ).toBe(true);
      expect(readPoll(db, f.scope, id)).toMatchObject({
        pending: null,
        displayed: poll.revision,
        remoteVersion: 2,
      });
      expect(
        db.prepare("SELECT text FROM messages WHERE platform_message_id='2'").pluck().get(),
      ).toContain('Голосование завершено');
      db.prepare('DELETE FROM messages WHERE id=?').run(id);
      expect(readPoll(db, f.scope, id)).toBeUndefined();
      expect(db.prepare('SELECT * FROM chat_poll_votes').all()).toEqual([]);
    });
  } finally {
    await f.close();
  }
});

test('без срока смена суток не закрывает опрос, после паузы кнопки отозваны', async () => {
  const f = await searchStorage();
  try {
    const id = await seed(f, null);
    await f.reopen();
    f.transact((db) => {
      expect(closePoll(db, f.scope, id, Date.now() + 86_400_000)).toBe(false);
      db.prepare(
        'INSERT INTO chat_controls(chat_id,generation,response_revision) VALUES(?,?,1)',
      ).run(f.scope.chatId, f.scope.generation);
      expect(
        acceptVote(db, f.scope, id, { userId: f.owner, index: 2, sequence: 1, eventId: '1' }),
      ).toBe(false);
    });
  } finally {
    await f.close();
  }
});

test('потеря квитанции таймера не разрешает поздний голос или повторное назначение срока', async () => {
  const f = await searchStorage();
  try {
    const id = await seed(f, null);
    const at = Date.now() + 60_000;
    const edit = f.transact((db) => {
      expect(stagePollDeadline(db, f.scope, id, 'vk:other', at)).toBe(false);
      expect(stagePollDeadline(db, f.scope, id, f.owner, at)).toBe(true);
      const poll = readPoll(db, f.scope, id)!;
      const request = updateRequest(f.scope, { ...poll, deadline: at });
      expect(stagePollUpdate(db, f.scope, poll, request)).toBe(true);
      expect(settlePoll(db, f.scope, id, request, { status: 'unknown' })).toBe(false);
      return request;
    });
    await f.reopen();
    f.transact((db) => {
      expect(stagePollDeadline(db, f.scope, id, f.owner, at + 60_000)).toBe(false);
      expect(readPoll(db, f.scope, id)).toMatchObject({
        state: 'open',
        pendingDeadline: at,
        deadline: null,
      });
      expect(
        acceptVote(
          db,
          f.scope,
          id,
          { userId: f.owner, index: 1, sequence: 3, eventId: 'late' },
          at,
        ),
      ).toBe(false);
      expect(
        settlePoll(
          db,
          f.scope,
          id,
          edit,
          { status: 'confirmed', messageId: '2', version: 2 },
          at + 10,
        ),
      ).toBe(true);
      expect(readPoll(db, f.scope, id)).toMatchObject({ pendingDeadline: null, deadline: at });
      expect(closePoll(db, f.scope, id, at + 11)).toBe(true);
      expect(closePoll(db, f.scope, id, at + 12)).toBe(false);
    });
  } finally {
    await f.close();
  }
});
