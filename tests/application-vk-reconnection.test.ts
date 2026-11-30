import { expect, test } from 'vitest';
import {
  answer,
  chat,
  fixture,
  mention,
  peer,
  until,
} from './helpers/application-response-fixture';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { pollMessage, vkPollPages } from './helpers/vk-poll-pages';

test('проверяет отзыв на последней странице до ответа, сохраняет соседнюю переписку и прежнюю границу', async () => {
  const feed = vkPollPages(),
    app = await fixture({ transport: feed.transport });
  const other = peer + 1;
  const state = (chatId: string) =>
    app.db.prepare('SELECT state FROM chat_connections WHERE chat_id=?').pluck().get(chatId);
  const accessible = (chatId: string, id: number) =>
    app.db
      .prepare(
        'SELECT count(*) FROM recap_visible_messages v JOIN messages m ON m.id=v.id WHERE v.chat_id=? AND m.platform_message_id=?',
      )
      .pluck()
      .get(chatId, String(id));
  let held: ReturnType<typeof feed.holdRead> | undefined;
  try {
    await app.connectGroup(other);
    feed.add(
      pollMessage(peer, 801, 'Детали прежнего обсуждения'),
      pollMessage(other, 801, 'Отдельная беседа'),
    );
    await until(() => expect(accessible(chat, 801)).toBe(1));
    await until(() => expect(accessible('vk:' + other, 801)).toBe(1));
    await app.stop();
    feed.add(
      pollMessage(peer, 802, mention),
      pollMessage(peer, 803, 'Запись с последующей правкой'),
    );
    feed.add(
      { ...pollMessage(peer, 801, ''), type: 'message_delete' },
      { ...pollMessage(peer, 803, ''), type: 'message_edit' },
    );
    held = feed.holdRead(2);
    const restart = app.restart();
    await held.entered;
    expect(state(chat)).toBe('uncertain');
    expect(app.complete).not.toHaveBeenCalled();
    expect(
      app.db.prepare("SELECT position FROM poll_checkpoints WHERE platform='vk'").pluck().get(),
    ).toBe('1');
    held.release();
    await restart;
    await app.published(802);
    expect(accessible(chat, 801)).toBe(0);
    expect(accessible(chat, 803)).toBe(0);
    expect(accessible('vk:' + other, 801)).toBe(1);
    expect(JSON.stringify(app.complete.mock.calls)).not.toContain('Детали прежнего обсуждения');
    expect(
      app.db
        .prepare('SELECT count(*) FROM messages WHERE chat_id=? AND platform_message_id=?')
        .pluck()
        .get(chat, '802'),
    ).toBe(1);
    expect(
      app.db
        .prepare('SELECT count(*) FROM connection_source_boundaries WHERE chat_id=?')
        .pluck()
        .get(chat),
    ).toBe(0);
  } finally {
    held?.release();
    await app.close();
  }
});

test('помнит реальный разрыв для недоступной группы через ещё один непрерывный перезапуск', async () => {
  const feed = vkPollPages(),
    app = await fixture({ transport: feed.transport, administrationIntervalMs: 20 });
  const other = peer + 1,
    neighbor = 'vk:' + other;
  const floor = (id: string) =>
    app.db
      .prepare('SELECT message_floor FROM connection_source_boundaries WHERE chat_id=?')
      .pluck()
      .get(id);
  const pending = (id: string) =>
    app.db.prepare('SELECT count(*) FROM connection_poll_gaps WHERE chat_id=?').pluck().get(id);
  try {
    await app.connectGroup(other);
    feed.add(pollMessage(peer, 810, 'Первая беседа'), pollMessage(other, 810, 'Вторая беседа'));
    await until(() =>
      expect(app.db.prepare('SELECT position FROM poll_checkpoints').pluck().get()).toBe('1'),
    );
    await app.stop();
    app.setGroupAllowed(other, false);
    feed.add();
    feed.forgetBefore(2);
    await app.restart();
    await until(() => expect(floor(chat)).toBeGreaterThan(0));
    expect(pending(neighbor)).toBe(1);
    const first = floor(chat);
    await app.stop();
    app.setGroupAllowed(other, true);
    feed.add(pollMessage(peer, 812, 'Новая реплика'));
    await app.restart();
    await until(() => expect(floor(neighbor)).toBeGreaterThan(0));
    expect(pending(neighbor)).toBe(0);
    expect(floor(chat)).toBe(first);
    expect(
      app.db
        .prepare("SELECT count(*) FROM recap_visible_messages WHERE text='Вторая беседа'")
        .pluck()
        .get(),
    ).toBe(0);
  } finally {
    await app.close();
  }
});

test('выход участника на последней странице отзывает его права до открытия беседы', async () => {
  const feed = vkPollPages(),
    app = await fixture({ transport: feed.transport });
  try {
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: 1, grantedBy: 'vk:73' }),
    );
    await app.stop();
    feed.add(pollMessage(peer, 845, 'Обсуждаем концерт'));
    const leaving = pollMessage(peer, 846, '', 73);
    feed.add({
      ...leaving,
      object: {
        message: { ...leaving.object.message, action: { type: 'chat_kick_user', member_id: 41 } },
      },
    });
    await app.restart();
    await until(() =>
      expect(app.db.prepare('SELECT position FROM poll_checkpoints').pluck().get()).toBe('2'),
    );
    expect(
      app.db
        .prepare(
          "SELECT 1 FROM bot_admin_grants WHERE chat_id=? AND user_id='vk:41' AND basis='explicit'",
        )
        .get(chat),
    ).toBeUndefined();
    expect(
      app.db
        .prepare(
          "SELECT count(*) FROM participant_events WHERE chat_id=? AND generation=? AND event_key='message:846'",
        )
        .pluck()
        .get(chat, app.scope.generation),
    ).toBe(1);
  } finally {
    await app.close();
  }
});

test('выход сообщества и пауза владельца на последних страницах закрывают обе беседы до обработки вопросов', async () => {
  const feed = vkPollPages(),
    app = await fixture({ transport: feed.transport });
  try {
    const neighbor = await app.connectGroup(peer + 1);
    await app.stop();
    feed.add(pollMessage(peer, 851, mention), pollMessage(peer + 1, 851, mention));
    const leaving = pollMessage(peer, 852, '', 73);
    feed.add({
      ...leaving,
      object: {
        message: { ...leaving.object.message, action: { type: 'chat_kick_user', member_id: -314 } },
      },
    });
    feed.add(pollMessage(73, 852, `/выключить-бота ${neighbor.chatId}@${neighbor.generation}`, 73));
    await app.restart();
    await until(() =>
      expect(app.db.prepare('SELECT position FROM poll_checkpoints').pluck().get()).toBe('3'),
    );
    expect(
      app.db.prepare('SELECT pause_reason FROM chat_connections WHERE chat_id=?').pluck().get(chat),
    ).toBe('membership_signal');
    expect(
      app.db.prepare('SELECT enabled FROM chats WHERE chat_id=?').pluck().get(neighbor.chatId),
    ).toBe(0);
    expect(app.complete).not.toHaveBeenCalled();
    expect(app.sends.filter((row) => row.reply_message?.conversation_message_id === 851)).toEqual(
      [],
    );
  } finally {
    await app.close();
  }
});

test('выключение владельцем в группе попадает в журнал до открытия истории, включение допускает только последующие реплики', async () => {
  const feed = vkPollPages(),
    app = await fixture({ transport: feed.transport });
  const enable = `/включить-бота ${chat}@${app.scope.generation}`;
  try {
    await app.stop();
    feed.add(pollMessage(peer, 860, mention), pollMessage(73, 861, enable, 73));
    feed.add(pollMessage(peer, 862, '/выключить-бота', 73));
    feed.add(pollMessage(peer, 863, mention));
    await app.restart();
    const position = app.db.prepare('SELECT position FROM poll_checkpoints').pluck();
    await until(() => expect(position.get()).toBe('3'));
    expect(app.db.prepare('SELECT enabled FROM chats WHERE chat_id=?').pluck().get(chat)).toBe(0);
    expect(
      app.db
        .prepare(
          "SELECT platform_message_id FROM messages WHERE chat_id=? AND platform_message_id IN ('860','862','863')",
        )
        .pluck()
        .all(chat),
    ).toEqual(['862']);
    expect(app.complete).not.toHaveBeenCalled();
    feed.add(pollMessage(73, 864, enable, 73));
    await until(() => expect(position.get()).toBe('4'));
    feed.add(pollMessage(peer, 865, mention));
    await app.published(865);
    expect(app.complete).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
});

test('ночь пустых опросов и повтор страницы сохраняют одну запись и один ответ в личке и группе', async () => {
  const app = await fixture({ active: true });
  try {
    const personal = app.submit('Первый вопрос', 41, undefined, 41);
    await app.published(personal);
    const scope = lifecycleBackend(app.storage).current(chat);
    await app.emptyPoll();
    app.at(8 * 60 * 60 * 1000);
    await app.emptyPoll();
    await app.transportRetry();
    for (const [destination, question] of [
      [peer, mention],
      [41, 'Утренний вопрос'],
    ] as const) {
      const id = app.submit(question, 41, undefined, destination);
      app.replay(id, destination);
      await app.published(id);
      expect(
        app.sends.filter((row) => row.reply_message?.conversation_message_id === id),
      ).toHaveLength(1);
      expect(
        app.db
          .prepare('SELECT count(*) FROM messages WHERE chat_id=? AND platform_message_id=?')
          .pluck()
          .get(`vk:${destination}`, String(id)),
      ).toBe(1);
    }
    expect(lifecycleBackend(app.storage).current(chat).generation).toBe(scope.generation);
  } finally {
    await app.close();
  }
});

test('первый вопрос владельца и участника после обрыва и перезапуска проходит однажды в прежней личке', async () => {
  const app = await fixture({ userRequests: 100, limit: 50 });
  try {
    for (const actor of [41, 73])
      await app.published(app.submit('До перерыва', actor, undefined, actor));
    const connections = app.db.prepare(
      "SELECT chat_id,generation FROM chat_connections WHERE chat_id IN ('vk:41','vk:73') ORDER BY chat_id",
    );
    const before = connections.all();
    for (const gap of [() => app.loseObservation(), () => app.restart()]) {
      await gap();
      for (const actor of [41, 73]) {
        const id = app.submit('После перерыва', actor, undefined, actor);
        app.replay(id, actor);
        await app.published(id);
        expect(
          app.sends.filter((row) => row.reply_message?.conversation_message_id === id),
        ).toHaveLength(1);
        const scope = lifecycleBackend(app.storage).current(`vk:${actor}`);
        expect(
          (await app.storage.messages.list(scope, { limit: 30 })).some(
            (row) => row.text === 'До перерыва',
          ),
        ).toBe(true);
      }
    }
    expect(connections.all()).toEqual(before);
    expect(app.complete).toHaveBeenCalledTimes(6);
  } finally {
    await app.close();
  }
});

test('после пропуска группа отвечает только по свежей истории, повторяет сверку прав и сохраняет первичный допуск', async () => {
  const app = await fixture({ active: true, administrationIntervalMs: 20 });
  try {
    const other = peer + 1,
      unknown = peer + 2;
    await app.connectGroup(other);
    const old = app.submit(mention + ' про секретный маркер до разрыва');
    await app.published(old);
    await app.loseObservation();
    app.setGroupAllowed(other, false);
    await app.emptyPoll();
    const fresh = app.submit(mention);
    await app.published(fresh);
    const after = lifecycleBackend(app.storage).current(chat);
    expect(
      (await app.storage.messages.list(after, { limit: 25 })).some(
        (row) => row.messageId === String(old),
      ),
    ).toBe(false);
    expect(
      app.db
        .prepare('SELECT text FROM messages WHERE chat_id=? AND platform_message_id=?')
        .pluck()
        .get(chat, String(old)),
    ).toContain('секретный маркер');
    expect(JSON.stringify(app.complete.mock.calls.at(-1)?.[0].messages)).not.toContain(
      'секретный маркер',
    );
    app.submit(mention, 41, undefined, unknown);
    const state = app.db.prepare('SELECT state FROM chat_connections WHERE chat_id=?').pluck();
    await until(() => expect(state.get(`vk:${unknown}`)).toBe('uncertain'));
    expect(state.get(`vk:${other}`)).toBe('uncertain');
    app.setGroupAllowed(other, true);
    app.at(31_000);
    await until(() => expect(state.get(`vk:${other}`)).toBe('active'));
    const second = app.submit(mention, 41, undefined, other);
    await app.published(second);
    expect(app.sends.filter((row) => row.peer_id === unknown)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('выключение владельцем во время сверки отменяет допуск, публикацию и повтор старого входа', async () => {
  const app = await fixture();
  try {
    const initial = app.submit(mention);
    await app.published(initial);
    await app.loseObservation();
    const held = app.holdRequest(
      (method, args) =>
        method === 'messages.getConversationsById' && String(args.peer_ids) === String(peer),
    );
    const fresh = app.submit(mention);
    await held.entered;
    app.submit(`/выключить-бота ${chat}@${app.scope.generation}`, 73, undefined, 73);
    await until(() =>
      expect(app.db.prepare('SELECT enabled FROM chats WHERE chat_id=?').pluck().get(chat)).toBe(0),
    );
    held.release();
    await app.restart();
    app.replay(fresh);
    await app.emptyPoll();
    expect(app.db.prepare('SELECT enabled FROM chats WHERE chat_id=?').pluck().get(chat)).toBe(0);
    expect(
      app.db
        .prepare('SELECT id FROM messages WHERE chat_id=? AND platform_message_id=?')
        .get(chat, String(fresh)),
    ).toBeUndefined();
    expect(app.complete).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
});

test('подтверждённые VK выход и новое приглашение отделяют прежнее поколение группы', async () => {
  const app = await fixture();
  try {
    const id = app.submit(mention);
    await app.published(id);
    const departure = app.membership('chat_kick_user', 73, -314);
    const arrival = app.membership('chat_invite_user', 73, -314);
    const get = () =>
      app.db
        .prepare('SELECT generation,state,pause_reason FROM chat_connections WHERE chat_id=?')
        .get(chat);
    await until(() =>
      expect(get()).toMatchObject({ state: 'uncertain', pause_reason: 'first_seen' }),
    );
    const next = get();
    expect(next).not.toMatchObject({ generation: app.scope.generation });
    expect(
      app.db
        .prepare('SELECT id FROM messages WHERE chat_id=? AND platform_message_id=?')
        .get(chat, String(id)),
    ).toBeUndefined();
    app.replay(departure, peer);
    app.replay(arrival, peer);
    await app.emptyPoll();
    expect(get()).toEqual(next);
  } finally {
    await app.close();
  }
});

test('выключенная владельцем личка остаётся закрытой после перезапуска и допускает служебное включение', async () => {
  const app = await fixture();
  try {
    for (const actor of [41, 73])
      await app.published(app.submit('Привет', actor, undefined, actor));
    const controls = app.db.prepare('SELECT enabled FROM chats WHERE chat_id=?').pluck();
    for (const actor of [41, 73]) {
      const target = lifecycleBackend(app.storage).current(`vk:${actor}`);
      app.submit(`/выключить-бота ${target.chatId}@${target.generation}`, 73, undefined, 73);
      await until(() => expect(controls.get(target.chatId)).toBe(0));
    }
    await app.restart();
    const previous = app.complete.mock.calls.length;
    for (const actor of [41, 73]) {
      const target = `vk:${actor}`;
      const generation = app.db
        .prepare('SELECT generation FROM chat_connections WHERE chat_id=?')
        .pluck()
        .get(target);
      const ignored = app.submit('При выключенном боте', actor, undefined, actor);
      app.replay(ignored, actor);
      app.submit(`/включить-бота ${target}@${generation}`, 73, undefined, 73);
      await until(() => expect(controls.get(target)).toBe(1));
      expect(
        app.db
          .prepare('SELECT id FROM messages WHERE text=? AND chat_id=?')
          .get('При выключенном боте', target),
      ).toBeUndefined();
      await app.published(app.submit('После включения', actor, undefined, actor));
    }
    expect(app.complete).toHaveBeenCalledTimes(previous + 2);
    expect(app.sends.some((row) => row.text === answer.text)).toBe(true);
  } finally {
    await app.close();
  }
});
