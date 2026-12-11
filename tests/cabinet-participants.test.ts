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
