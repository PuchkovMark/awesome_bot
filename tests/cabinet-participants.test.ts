import { importMemberHistory } from '../src/app/import-member-history';
import { importParticipantActivity } from '../src/app/import-participant-activity';
import { memberStatistics } from '../src/storage/member-statistics';
import { VkApiError } from '../src/channels/vk/api';
import { deletionRequest, confirmDeletion } from '../src/storage/personal-deletion';
import { expect, test, vi } from 'vitest';
import type { UserId, MembershipEvent } from '../src/contracts/index';
import { cabinetOperations } from '../src/app/cabinet-bot';
import { createAuthorizationService } from '../src/core/authorization/service';
import { metricsWindow } from '../src/core/chat-request-metrics';
import { memberReport } from '../src/storage/cabinet-participants';
import { recordSentModelAttempt } from '../src/storage/chat-request-metrics-store';
import { startGeneratorUsage, finishGeneratorUsage } from '../src/storage/media-token-store';
import { recordParticipantRequest } from '../src/storage/participant-activity-store';
import { participantRegistryStore } from '../src/storage/participant-registry';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

const day = Date.UTC(2026, 11, 10),
  chat = 'vk:2000000017',
  owner = 'vk:17',
  anna = 'vk:41',
  boris = 'vk:42';

test('общая линия сообщений считает всех авторов, сохраняет UTC, нули и неизвестные интервалы', async () => {
  const first = Date.UTC(2026, 11, 1);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(first);
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, chat);
    await storage.chats.create(scope, { createdAt: first, enabled: true, responseMode: 'normal' });
    const db = lifecycleBackend(storage).transaction(scope, (db) => db);
    db.prepare('UPDATE participant_activity_collection SET started_at=? WHERE chat_id=?').run(
      first,
      chat,
    );
    for (const [i, at, user] of [
      [1, first, anna],
      [2, first + 7 * 86400000, boris],
      [3, first + 7 * 86400000 + 3600000, anna],
    ] as const)
      await storage.messages.append(scope, {
        chatId: chat,
        messageId: String(i),
        userId: user,
        authorName: 'Участник',
        role: 'user',
        text: 'Пример',
        timestamp: at,
        senderBot: false,
      });
    const now = first + 8 * 86400000 - 1;
    const report = (p: 'today' | 'week' | 'month' | 'year') =>
      memberReport(storage, owner, scope, false, metricsWindow(p, now), '', {
        section: 'messages',
      })!;
    expect(report('week').members).toEqual([]);
    expect(
      report('today')
        .messageTimeline?.points.map((p) => p.count)
        .slice(0, 3),
    ).toEqual([1, 1, 0]);
    expect(report('week').messageTimeline?.points.map((p) => p.count)).toEqual([0, 2]);
    const month = report('month').messageTimeline!;
    expect(month.total).toEqual({ count: 3, coverage: 'complete' });
    expect(month.weekdays[1]).toEqual({ count: 3, coverage: 'complete' });
    const year = report('year').messageTimeline!;
    expect(year.points[0]).toMatchObject({ count: null, coverage: 'none' });
    expect(year.points[11]).toMatchObject({ count: 3, coverage: 'complete' });
    expect(year.total).toEqual({ count: 3, coverage: 'partial' });
  } finally {
    await storage.close();
    clock.mockRestore();
  }
});

test('сверка истории восстанавливает только свои подтверждённые сообщения, решения очереди и их расход', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(day);
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, chat);
    await storage.chats.create(scope, { createdAt: day, enabled: true, responseMode: 'normal' });
    const budget = tokenBudgetStore(storage);
    budget.finishObservation(
      scope,
      budget.beginObservation(scope, day),
      { complete: true, people: 1, members: [{ userId: anna, role: 'member' }] },
      day,
    );
    const db = lifecycleBackend(storage).transaction(scope, (db) => db);
    const generation = scope.generation;
    const at = day + 1000;
    const ids: number[] = [];
    for (let cmid = 1; cmid <= 3; cmid++) {
      ids.push(
        (
          await storage.messages.append(scope, {
            chatId: chat,
            messageId: String(cmid),
            userId: anna,
            authorName: 'Анна',
            role: 'user',
            text: 'Сообщение',
            timestamp: at,
            senderBot: false,
          })
        ).id,
      );
    }
    db.prepare('UPDATE participant_activity_collection SET started_at=? WHERE chat_id=?').run(
      day + 86400000,
      chat,
    );
    db.prepare('INSERT INTO connection_source_boundaries VALUES(?,?,1,?,0,0,0)').run(
      chat,
      generation,
      ids[1],
    );
    const job = Number(
      db
        .prepare(
          "INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,route_group,route_kind,group_reply_assessment) VALUES(?,?,?,?,?,'queued',1,'name','name')",
        )
        .run(chat, generation, ids[0], at, at + 5000).lastInsertRowid,
    );
    const fact = db.prepare(
      'INSERT INTO chat_metrics_attempts(chat_id,generation,attempt_key,admitted_at,series,input_tokens,output_tokens) VALUES(?,?,?,?,?,?,?)',
    );
    for (const [key, series] of [
      ['job:' + job + ':1', 'main'],
      ['job:' + job + '0:1', 'main'],
      ['job:0' + job + ':1', 'main'],
      ['job:' + job + 'x:1', 'main'],
      ['bad:' + job + ':1', 'main'],
      ['summary:' + job + ':1', 'main'],
      ['job:' + job + ':2', 'gate_name'],
    ])
      fact.run(chat, generation, key, at, series, 6241, 613);
    db.prepare(
      "INSERT INTO chat_generator_tokens(chat_id,generation,job,ordinal,at,source,outcome,input_tokens,output_tokens) VALUES(?,?,?,0,?,'answer','ready',2,NULL)",
    ).run(chat, generation, job, at);
    const items = [1, 2].map((id) => ({
      peer_id: Number(chat.slice(3)),
      conversation_message_id: id,
      from_id: id === 1 ? 41 : 99,
      date: at / 1000,
    }));
    const request = vi.fn(async () => ({ count: items.length, items }));
    const report = () =>
      memberReport(storage, owner, scope, false, metricsWindow('today', at + 1))!;
    expect(report().members[0]?.messages).toBe(1);
    const graph = () =>
      memberReport(storage, owner, scope, false, metricsWindow('today', at + 1), '', {
        section: 'messages',
      })!;
    expect(report().messageChecks).toMatchObject({
      confirmed: 1,
      pending: 2,
      excluded: 0,
      unavailable: 0,
    });
    expect(graph().messageChecks).toEqual(report().messageChecks);
    expect(await importParticipantActivity(db, { request }, chat, at)).toMatchObject({
      checked: 2,
      verified: 1,
      added: 1,
    });
    expect(request).toHaveBeenCalledWith(
      'messages.getByConversationMessageId',
      { peer_id: Number(chat.slice(3)), conversation_message_ids: '1,2' },
      {},
    );
    expect(await importParticipantActivity(db, { request }, chat, at)).toMatchObject({
      added: 0,
      removed: 0,
    });
    expect(report().members[0]).toMatchObject({
      messages: 2,
      requests: 1,
      model: { input: '6241', output: '613', attempts: '1' },
      generator: { input: '2', unknownOutput: '1' },
    });
    const breakdown = () =>
      memberStatistics(db, scope, anna, metricsWindow('today', at + 1), at + 1)?.tokens;
    expect(breakdown()).toMatchObject([
      { purpose: 'main', input: '6241', output: '613', attempts: '1' },
    ]);
    expect(report().messageChecks).toMatchObject({
      confirmed: 2,
      pending: 0,
      excluded: 1,
      unavailable: 0,
    });
    expect(graph().messageChecks).toEqual(report().messageChecks);
    expect(graph().messageTimeline?.total).toEqual({ count: 2, coverage: 'partial' });
    expect(report().coverage).toMatchObject({ requests: 'partial', tokens: 'partial' });
    expect(report().starts).toMatchObject({ requests: at, tokens: at });
    expect(
      db
        .prepare('SELECT count(*) FROM personal_visible_messages WHERE chat_id=?')
        .pluck()
        .get(chat),
    ).toBe(1);
    await expect(
      importParticipantActivity(db, { request: async () => ({ count: 2, items: [] }) }, chat, at),
    ).rejects.toThrow();
    expect(report().members[0]?.requests).toBe(1);
    db.prepare('UPDATE connection_source_boundaries SET revision=2 WHERE chat_id=?').run(chat);
    expect(report().members[0]).toMatchObject({ messages: 1, requests: null, model: null });
    expect(breakdown()).toEqual([]);
    expect(report().messageChecks).toMatchObject({ confirmed: 1, pending: 2, excluded: 0 });
    await importParticipantActivity(db, { request }, chat, at);
    const { code } = deletionRequest(db, scope, anna, 'erase-history', at + 2);
    db.prepare(
      'INSERT OR IGNORE INTO personal_hidden_messages(message_id,code,disputed) VALUES(?,?,0)',
    ).run(ids[0], code);
    expect(report().members[0]?.messages).toBe(1);
    expect(
      await importParticipantActivity(
        db,
        { request: async () => ({ count: 0, items: [] }) },
        chat,
        at,
      ),
    ).toMatchObject({ added: 0, removed: 1 });
    const current = scopeFor(storage, chat);
    expect(
      lifecycleBackend(storage).transaction(current, (connection) =>
        confirmDeletion(connection, current, anna, code, at + 3),
      ),
    ).toBe(true);
    expect(
      memberReport(storage, owner, scope, false, metricsWindow('today', at + 4), '', {
        section: 'messages',
      })?.messageTimeline?.total.count,
    ).toBeNull();
  } finally {
    await storage.close();
    clock.mockRestore();
  }
});
test('два вступления, выход, исключение, сверки и уточнение после перезапуска', async () => {
  const files = storageFixture(),
    clock = vi.spyOn(Date, 'now').mockReturnValue(day);
  let storage = await openStorage(files.path);
  try {
    let scope = scopeFor(storage, chat);
    const ids = Array.from({ length: 10 }, (_, i) => ('vk:' + (100 + i)) as UserId);
    const snapshot = (at: number, users: UserId[]) => {
      const budget = tokenBudgetStore(storage);
      return budget.finishObservation(
        scope,
        budget.beginObservation(scope, at),
        {
          complete: true,
          people: users.length,
          members: users.map((userId) => ({ userId, role: 'member' })),
        },
        at,
      );
    };
    const event = (user: UserId, change: MembershipEvent['change'], at: number, key: string) =>
      participantRegistryStore(storage).observe(
        scope,
        {
          kind: 'membership',
          chatId: chat,
          subjectId: user,
          actorId: owner,
          change,
          timestamp: at,
        },
        key,
      );
    const report = (at: number) =>
      memberReport(storage, owner, scope, false, metricsWindow('today', at))!;
    expect(snapshot(day, ids)).toBe(true);
    expect(report(day + 1).total?.joined).toBe(0);
    event(anna, 'invited', day + 1, 'invite');
    event(anna, 'joined', day + 2, '1');
    event(anna, 'joined', day + 2, '1');
    event(anna, 'left', day + 3, '2');
    event(anna, 'joined', day + 4, '3');
    event(ids[0]!, 'removed', day + 5, '4');
    const current: UserId[] = [...ids.slice(1), anna];
    expect(snapshot(day + 6, current)).toBe(true);
    expect(report(day + 7)).toMatchObject({
      people: 10,
      total: {
        joined: 2,
        joinedPeople: 1,
        departed: 2,
        departedPeople: 2,
        removed: 1,
        voluntary: 1,
        net: 0,
      },
    });
    const budget = tokenBudgetStore(storage);
    expect(
      budget.finishObservation(
        scope,
        budget.beginObservation(scope, day + 8),
        { complete: false },
        day + 8,
      ),
    ).toBe(false);
    expect(snapshot(day + 12, [...current, boris])).toBe(true);
    expect(report(day + 13).intervals).toEqual([
      { from: day + 6, through: day + 12, joined: 1, departed: 0 },
    ]);
    await storage.close();
    storage = await openStorage(files.path);
    scope = scopeFor(storage, chat);
    event(boris, 'joined', day + 10, 'late');
    expect(report(day + 14)).toMatchObject({
      total: { joined: 3 },
      intervals: [],
      coverage: { movements: 'partial' },
    });
    expect(report(day - 1).total).toBeNull();
  } finally {
    await storage.close();
    clock.mockRestore();
    files.cleanup();
  }
});
test('строки Анны, Бориса и молчаливого участника, поздний расход и локальные права', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(day);
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, chat),
      other = scopeFor(storage, 'vk:2000000099'),
      life = lifecycleBackend(storage),
      budget = tokenBudgetStore(storage);
    const silent = 'vk:43';
    const users = [anna, boris, silent, owner] as const;
    budget.finishObservation(
      scope,
      budget.beginObservation(scope, day),
      {
        complete: true,
        people: users.length,
        members: users.map((userId) => ({ userId, role: 'member' })),
      },
      day,
    );
    await storage.chats.create(other, { createdAt: day, enabled: true, responseMode: 'normal' });
    const write = async (i: number, user: UserId, text: string, attachmentCount = 0) => {
      const message: import('../src/storage/types').MessageInput = {
        chatId: chat,
        messageId: String(i),
        userId: user,
        authorName: user === anna ? 'Анна' : 'Борис',
        role: 'user' as const,
        text,
        timestamp: day + i,
        senderBot: false,
        attachmentCount,
      };
      return (await storage.messages.append(scope, message)).id;
    };
    await write(1, anna, 'Привет');
    await write(2, anna, '', 1);
    await write(2, anna, '', 1);
    const source = await write(3, anna, '@бот'),
      denied = await write(4, boris, '@бот');
    life.transaction(scope, (db) => {
      for (const id of [source, source, denied]) recordParticipantRequest(db, scope, id, day + 10);
      db.prepare(
        "INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state) VALUES(?,?,?,?,?,'queued')",
      ).run(chat, scope.generation, source, day + 10, day + 90000);
      db.prepare(
        "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?, 'creator',?)",
      ).run(chat, owner, day);
      db.prepare(
        "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?, 'explicit',?)",
      ).run(chat, boris, day);
    });
    for (const [key, executor, input, output] of [
      ['one', 'main', 80, 20],
      ['two', 'subagent', 20, 5],
    ] as const) {
      budget.reserve(scope, true, { key, purpose: 'direct', input: 100, output: 100 }, day + 11);
      life.transaction(scope, (db) =>
        recordSentModelAttempt(
          db,
          scope,
          key,
          {
            id: 1,
            step: executor === 'main' ? { executor, step: 1 } : { executor, step: 1, branch: 1 },
          },
          day + 11,
        ),
      );
      budget.reconcile(scope, key, { input, output: executor === 'main' ? null : output });
    }
    const read = (at = day + 3600000) =>
      memberReport(storage, owner, scope, false, metricsWindow('today', at))!;
    expect(read().members.find((r) => r.user === anna)).toMatchObject({
      messages: 3,
      requests: 1,
      lastMessage: day + 3,
      model: { input: '100', output: '5', unknownOutput: '1' },
    });
    budget.reconcile(scope, 'one', { input: 80, output: 20 });
    budget.reconcile(scope, 'one', { input: 80, output: 20 });
    life.transaction(scope, (db) => {
      startGeneratorUsage(db, scope, 1, 0, day + 15);
      finishGeneratorUsage(db, scope, 1, 0, 2, 3);
    });
    expect(read().members.find((r) => r.user === anna)).toMatchObject({
      model: { input: '100', output: '25', attempts: '2' },
      generator: { input: '2', output: '3' },
    });
    expect(read().members.find((r) => r.user === boris)).toMatchObject({
      messages: 1,
      requests: 1,
      model: { input: '0', output: '0' },
    });
    expect(read().members.find((r) => r.user === silent)).toMatchObject({
      messages: 0,
      requests: 0,
      lastMessage: null,
    });
    expect(read(day + 86400020).members.find((r) => r.user === anna)).toMatchObject({
      messages: 0,
      requests: 0,
      lastMessage: day + 3,
    });
    const auth = await createAuthorizationService({
      store: storage.authorization,
      config: { ownerId: owner, reasonMaxLength: 100, reasonRetentionDays: 5 },
    });
    const call = cabinetOperations({
      storage,
      authorization: auth,
      ownerId: owner,
      group: (id) => id.startsWith('vk:2000'),
      clock: () => day + 100,
    });
    const query = {
      operation: 'members',
      chatId: chat,
      generation: scope.generation,
      view: 'local',
      period: 'today',
    } as const;
    for (const [who, role] of [
      [owner, 'creator'],
      [boris, 'admin'],
    ] as const) {
      expect(await call(who, { operation: 'member_chats' })).toMatchObject({
        ok: true,
        value: { chats: [{ chatId: chat, role }] },
      });
      expect((await call(who, query)).ok).toBe(true);
      expect(
        (await call(who, { ...query, chatId: other.chatId, generation: other.generation })).ok,
      ).toBe(false);
    }
    life.transaction(other, (db) =>
      db
        .prepare(
          "INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?, 'explicit',?)",
        )
        .run(other.chatId, owner, day),
    );
    const adminQuery = { ...query, chatId: other.chatId, generation: other.generation };
    expect(await call(owner, { operation: 'member_chats' })).toMatchObject({
      ok: true,
      value: {
        chats: [
          { chatId: chat, role: 'creator' },
          { chatId: other.chatId, role: 'admin' },
        ],
      },
    });
    expect((await call(owner, adminQuery)).ok).toBe(true);
    life.transaction(other, (db) =>
      db
        .prepare('DELETE FROM bot_admin_grants WHERE chat_id=? AND user_id=?')
        .run(other.chatId, owner),
    );
    expect((await call(owner, adminQuery)).ok).toBe(false);
    expect((await call(owner, query)).ok).toBe(true);
    expect((await call(silent, query)).ok).toBe(false);
    expect((await call(boris, { ...query, view: 'owner' })).ok).toBe(false);
    life.transaction(scope, (db) =>
      db.prepare('DELETE FROM bot_admin_grants WHERE chat_id=? AND user_id=?').run(chat, boris),
    );
    expect((await call(boris, { ...query, after: anna })).ok).toBe(false);
    life.transaction(scope, (db) => {
      const { code } = deletionRequest(db, scope, anna, 'erase-anna', day + 101);
      expect(confirmDeletion(db, scope, anna, code, day + 102)).toBe(true);
      recordParticipantRequest(db, scope, source, day + 103);
      for (const [table, column] of [
        ['participant_requests', 'user_id'],
        ['participant_movements', 'user_id'],
        ['chat_metrics_attempts', 'participant_id'],
        ['chat_generator_tokens', 'participant_id'],
      ] as const) {
        expect(
          db
            .prepare(
              `SELECT count(*) FROM ${table} WHERE chat_id=? AND generation=? AND ${column}=?`,
            )
            .pluck()
            .get(chat, scope.generation, anna),
        ).toBe(0);
      }
    });
    expect(read().members.map((row) => row.user)).not.toContain(anna);
    const stillVisible = await call(owner, query);
    expect(
      stillVisible.ok &&
        'members' in stillVisible.value &&
        stillVisible.value.members.some((row) => row.user === anna),
    ).toBe(false);
  } finally {
    await storage.close();
    clock.mockRestore();
  }
});

test('пауза разрывает наблюдение, новое подключение не получает прежних участников и обращений', async () => {
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, chat),
      life = lifecycleBackend(storage),
      now = Date.now();
    await storage.chats.create(scope, { createdAt: now, enabled: true, responseMode: 'normal' });
    const id = (
      await storage.messages.append(scope, {
        chatId: chat,
        messageId: '17',
        userId: anna,
        authorName: 'Анна',
        role: 'user',
        text: 'проверка',
        timestamp: now,
        senderBot: false,
        attachmentCount: 0,
      })
    ).id;
    life.transaction(scope, (db) => {
      recordParticipantRequest(db, scope, id, now);
      db.prepare('UPDATE chats SET enabled=0 WHERE chat_id=?').run(chat);
    });
    const current = () => metricsWindow('today', Date.now() + 50);
    const paused = memberReport(storage, owner, scope, false, current())!;
    expect(paused.coverage.requests).not.toBe('complete');
    life.transaction(scope, (db) => {
      expect(
        db
          .prepare(
            "SELECT count(*) FROM participant_activity_gaps WHERE chat_id=? AND generation=? AND kind='journal' AND ended_at IS NULL",
          )
          .pluck()
          .get(chat, scope.generation),
      ).toBe(1);
      db.prepare('UPDATE chats SET enabled=1 WHERE chat_id=?').run(chat);
      expect(
        db
          .prepare(
            "SELECT count(*) FROM participant_activity_gaps WHERE chat_id=? AND generation=? AND kind='journal' AND ended_at IS NULL",
          )
          .pluck()
          .get(chat, scope.generation),
      ).toBe(0);
    });
    life.apply(life.begin(chat), { confidence: 'confirmed', bot: 'absent' });
    const next = scopeFor(storage, chat);
    expect(next.generation).not.toBe(scope.generation);
    expect(memberReport(storage, owner, scope, false, current())).toBeNull();
    expect(memberReport(storage, owner, next, false, current())!.members).toEqual([]);
    life.transaction(next, (db) => {
      expect(
        db.prepare('SELECT count(*) FROM participant_requests WHERE chat_id=?').pluck().get(chat),
      ).toBe(0);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    });
  } finally {
    await storage.close();
  }
});

test('таблица сортирует всю беседу до пагинации, график обходится без списка людей', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(day);
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, chat);
    await storage.chats.create(scope, { createdAt: day, enabled: true, responseMode: 'normal' });
    const users = Array.from({ length: 65 }, (_, i) => `vk:${100 + i}` as const),
      budget = tokenBudgetStore(storage);
    budget.finishObservation(
      scope,
      budget.beginObservation(scope, day),
      {
        complete: true,
        people: users.length,
        members: users.map((userId) => ({ userId, role: 'member' })),
      },
      day,
    );
    for (let i = 1; i <= 3; i++) {
      const userId = users[users.length - (i % 2) - 1]!;
      const message = await storage.messages.append(scope, {
        authorName: 'Участник',
        chatId: chat,
        messageId: String(i),
        senderBot: false,
        userId,
        role: 'user',
        text: 'Сообщение',
        timestamp: day + i,
      });
      if (i === 1)
        lifecycleBackend(storage).transaction(scope, (db) =>
          recordParticipantRequest(db, scope, message.id, day + i),
        );
    }
    const w = metricsWindow('today', day + 100);
    const query = {
      section: 'activity',
      sort: 'messages',
      direction: 'desc',
      offset: 0,
      limit: 10,
    } as const;
    const first = memberReport(storage, owner, scope, false, w, undefined, query)!;
    expect(first.totalMembers).toBe(65);
    expect(first.members).toHaveLength(10);
    expect(first.members.slice(0, 2).map((m) => [m.user, m.messages])).toEqual([
      [users[63], 2],
      [users[64], 1],
    ]);
    const next = memberReport(storage, owner, scope, false, w, undefined, {
      ...query,
      offset: 10,
    })!;
    expect(first.members.some((m) => next.members.some((n) => m.user === n.user))).toBe(false);
    expect(first.points).toEqual([]);
    expect(
      memberReport(storage, owner, scope, false, w, undefined, { ...query, direction: 'asc' })!
        .members[0]!.messages,
    ).toBe(0);
    expect(
      memberReport(storage, owner, scope, false, w, undefined, { ...query, sort: 'requests' })!
        .members[0]!.requests,
    ).toBe(1);
    const chart = memberReport(storage, owner, scope, false, w, undefined, {
      section: 'movements',
    })!;
    expect(chart.members).toEqual([]);
    expect(chart.points).toHaveLength(1);
  } finally {
    await storage.close();
    clock.mockRestore();
  }
});

test('история VK дополняет только аналитику текущего подключения, повтор не удваивает события', async () => {
  const storage = await openStorage(':memory:');
  const now = Date.now(),
    start = now - 86400000,
    at = Math.floor((now - 3600000) / 1000);
  try {
    const scope = scopeFor(storage, chat);
    await storage.chats.create(scope, { createdAt: start, enabled: true, responseMode: 'normal' });
    const db = lifecycleBackend(storage).transaction(scope, (db) => db);
    db.prepare('UPDATE chat_metrics_collection SET started_at=? WHERE chat_id=?').run(start, chat);
    db.prepare('UPDATE participant_activity_collection SET started_at=? WHERE chat_id=?').run(
      now,
      chat,
    );
    for (const k of [3, 4, 5, 6])
      db.prepare('INSERT INTO participant_events VALUES(?,?,?)').run(
        chat,
        scope.generation,
        'message:' + k,
      );
    const peer = Number(chat.slice(3));
    const records = [
      {
        peer_id: peer,
        conversation_message_id: 3,
        date: at,
        from_id: 41,
        action: { type: 'chat_invite_user_by_link', member_id: 41 },
      },
      {
        peer_id: peer,
        conversation_message_id: 4,
        date: at + 1,
        from_id: 41,
        action: { type: 'chat_kick_user', member_id: 41 },
      },
      {
        peer_id: peer,
        conversation_message_id: 5,
        date: at + 2,
        from_id: 42,
        action: { type: 'chat_invite_user', member_id: 47 },
      },
      {
        peer_id: peer + 1,
        conversation_message_id: 6,
        date: at + 3,
        from_id: 42,
        action: { type: 'chat_kick_user', member_id: 48 },
      },
    ];
    const api = {
      request: vi.fn(async (method: string) => {
        if (method === 'messages.getHistory') throw new VkApiError(15);
        if (method === 'messages.getByConversationMessageId') return { items: records };
        return {
          count: 3,
          items: [
            { member_id: 41, join_date: at },
            { member_id: 42, join_date: at + 5 },
            { member_id: 43, join_date: Math.floor(start / 1000) - 1 },
          ],
        };
      }),
    };
    expect(await importMemberHistory(db, api, chat, now)).toMatchObject({
      historyAvailable: false,
      added: { joined: 3, left: 1, removed: 0 },
    });
    expect((await importMemberHistory(db, api, chat, now)).added).toEqual({
      joined: 0,
      left: 0,
      removed: 0,
    });
    expect(
      db.prepare('SELECT count(*) FROM chat_participants WHERE chat_id=?').pluck().get(chat),
    ).toBe(0);
    expect(
      memberReport(storage, owner, scope, false, metricsWindow('month', now))
        ?.earliestKnownMovement,
    ).toBe((Math.floor(start / 1000) - 1) * 1000);
    const fullApi = {
      request: vi.fn(async (method: string) => {
        if (method === 'messages.getHistory')
          return {
            items: [
              ...records,
              { ...records[0]!, conversation_message_id: 7 },
              { ...records[1]!, conversation_message_id: 8 },
              { ...records[1]!, conversation_message_id: 8 },
            ],
          };
        return method === 'messages.getByConversationMessageId'
          ? { items: records }
          : { count: 1, items: [{ member_id: 41, join_date: at }] };
      }),
    };
    expect(await importMemberHistory(db, fullApi, chat, now)).toMatchObject({
      historyAvailable: true,
      added: { joined: 1, left: 1, removed: 0 },
    });
    expect((await importMemberHistory(db, fullApi, chat, now)).added).toEqual({
      joined: 0,
      left: 0,
      removed: 0,
    });
    const changed = {
      request: vi.fn(async (method: string) => {
        if (method === 'messages.getHistory') {
          db.prepare('UPDATE chats SET enabled=0 WHERE chat_id=?').run(chat);
          return { items: [] };
        }
        return { count: 0, items: [] };
      }),
    };
    await expect(importMemberHistory(db, changed, chat, now)).rejects.toThrow(
      'Подключение изменилось',
    );
  } finally {
    await storage.close();
  }
});

test('загрузчик истории сохраняет границу нового поколения после удаления беседы', async () => {
  const storage = await openStorage(':memory:');
  const now = Date.now(),
    start = now - 3_600_000;
  try {
    const earlier = scopeFor(storage, 'vk:2000000072');
    const db = lifecycleBackend(storage).transaction(earlier, (connection) => connection);
    db.prepare('DELETE FROM chat_connections WHERE chat_id=?').run(earlier.chatId);
    const scope = scopeFor(storage, chat);
    await storage.chats.create(scope, { createdAt: start, enabled: true, responseMode: 'normal' });
    db.prepare('UPDATE chat_metrics_collection SET started_at=? WHERE chat_id=?').run(start, chat);
    db.prepare('UPDATE participant_activity_collection SET started_at=? WHERE chat_id=?').run(
      now,
      chat,
    );
    const api = {
      request: vi.fn(async (method: string) =>
        method === 'messages.getHistory'
          ? { items: [] }
          : {
              count: 2,
              items: [
                { member_id: 41, join_date: Math.floor(start / 1000) - 1 },
                { member_id: 42, join_date: Math.floor(start / 1000) + 1 },
              ],
            },
      ),
    };
    expect(await importMemberHistory(db, api, chat, now)).toMatchObject({
      from: start,
      added: { joined: 1, left: 0, removed: 0 },
    });
  } finally {
    await storage.close();
  }
});
