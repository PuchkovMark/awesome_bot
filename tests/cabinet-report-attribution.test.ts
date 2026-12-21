import { test, expect, vi } from 'vitest';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { createAuthorizationService } from '../src/core/authorization/service';
import { cabinetOperations } from '../src/app/cabinet-bot';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import {
  tagModelAttempt,
  startGeneratorUsage,
  finishGeneratorUsage,
} from '../src/storage/media-token-store';
import {
  confirmMediaAssets,
  rememberMediaAsset,
  writeMediaBucket,
} from '../src/storage/media-activity-store';
import { markMediaRequest, addChatMetrics } from '../src/storage/chat-request-metrics-store';
import type { QueueWork } from '../src/storage/queue-types';

test('три попытки F4.6, поздняя сверка, расход генератора и доставленные изображения в двух периодах UTC', async () => {
  const day = Date.UTC(2026, 11, 9),
    first = day + 86_399_000,
    second = day + 86_400_200;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(first);
  const storage = await openStorage(':memory:');
  const ownerId = 'vk:17';
  const authorization = await createAuthorizationService({
    store: storage.authorization,
    config: { ownerId, reasonMaxLength: 100, reasonRetentionDays: 5 },
  });
  try {
    const scope = scopeFor(storage, 'vk:2000000017');
    await storage.chats.create(scope, { responseMode: 'normal', enabled: true, createdAt: first });
    const life = lifecycleBackend(storage);
    const budget = tokenBudgetStore(storage);
    const chatTitles = vi.fn(async () => new Map([[scope.chatId, 'Музей']]));
    const call = cabinetOperations({
      storage,
      ownerId,
      authorization,
      group: () => true,
      chatTitles,
    });
    const report = async (period: 'today' | 'week' | 'month' | 'year') => {
      const result = await call(ownerId, {
        operation: 'report',
        chatId: scope.chatId,
        generation: scope.generation,
        period,
      });
      if (!result.ok || !('split' in result.value)) throw Error('Отчёт недоступен');
      return result.value;
    };
    const work = {
      scope,
      receivedAt: first,
      messageId: 1,
      route: { kind: 'mention' },
    } as QueueWork;
    life.transaction(scope, (db) => {
      addChatMetrics(db, scope, first, 'requests', { requests: 1 });
      for (const kind of ['image', 'web', 'web'] as const) markMediaRequest(db, work, kind);
      writeMediaBucket(db, scope, first, {
        operation: 'search',
        outcome: 'started',
        source: 'image',
      });
      writeMediaBucket(db, scope, first, {
        operation: 'serper',
        outcome: 'empty',
        source: 'image',
        durationMs: 30,
      });
      writeMediaBucket(db, scope, first, {
        operation: 'tavily',
        outcome: 'ok',
        source: 'image',
        durationMs: 50,
      });
      writeMediaBucket(db, scope, first, { operation: 'page', outcome: 'ok' });
      expect(rememberMediaAsset(db, scope, 2, 'slide:0', 'generated', 1, first)).toBe(true);
      expect(rememberMediaAsset(db, scope, 2, 'slide:0', 'generated', 1, first + 1)).toBe(false);
      for (let i = 0; i < 2; i++)
        confirmMediaAssets(db, scope, 1, first, {
          generated: false,
          found: 1,
          slides: false,
          replyPhoto: false,
        });
      startGeneratorUsage(db, scope, 2, 0, first);
      finishGeneratorUsage(db, scope, 2, 0, 8, undefined);
      finishGeneratorUsage(db, scope, 2, 0, 8, undefined);
    });
    for (const [key, kinds, input, output, at] of [
      ['pic', ['image'], 20, 5, first],
      ['find', ['web'], 10, 5, first],
      ['answer', ['image', 'web'], 60, null, second],
    ] as const) {
      clock.mockReturnValue(at);
      expect(
        budget.reserve(scope, true, { key, purpose: 'direct', input: 100, output: 100 }, at),
      ).toBe(true);
      budget.meter(scope, key).sent?.();
      life.transaction(scope, (db) => {
        for (const kind of kinds) tagModelAttempt(db, scope, key, kind);
      });
      budget.reconcile(scope, key, { input, output });
    }
    const pending = await report('today');
    expect(pending.total?.tokens).toMatchObject({ input: '60', output: '0', unknownOutput: '1' });
    budget.reconcile(scope, 'answer', { input: 60, output: 10 });
    budget.reconcile(scope, 'answer', { input: 60, output: 10 });
    const result = await report('week');
    expect(result.total).toMatchObject({
      requests: '1',
      images: '1',
      web: '1',
      tokens: { input: '90', output: '20', unknownOutput: '0' },
    });
    expect(result.split).toMatchObject({
      image: { input: '20', output: '5' },
      web: { input: '10', output: '5' },
      both: { input: '60', output: '10', attempts: '1' },
      generator: { input: '8', output: '0', unknownOutput: '1', attempts: '1' },
    });
    expect(result.operations).toContainEqual({
      operation: 'delivered_photo',
      source: 'internet',
      outcome: 'ok',
      count: 1,
      meanMs: null,
    });
    expect(result.operations.some((r) => r.operation === 'delivered_slide')).toBe(false);
    expect(result.operations).toContainEqual({
      operation: 'serper',
      source: 'image',
      outcome: 'empty',
      count: 1,
      meanMs: 30,
    });
    expect((await report('month')).points.length).toBe(10);
    expect((await report('year')).points.length).toBe(12);
    expect((await report('today')).split.image.attempts).toBe('0');
    life.transaction(scope, (db) => {
      startGeneratorUsage(db, scope, 3, 0, second);
      finishGeneratorUsage(db, scope, 3, 0, 8, 0);
    });
    expect((await report('today')).split.generator).toMatchObject({
      output: '0',
      unknownOutput: '0',
      attempts: '1',
    });
    life.transaction(scope, (db) => {
      for (const [actor, basis] of [
        ['vk:27', 'creator'],
        ['vk:28', 'explicit'],
      ])
        db.prepare(
          'INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?,?,?)',
        ).run(scope.chatId, actor, basis, first);
    });
    for (const period of ['today', 'week', 'month', 'year'] as const) {
      const global = await report(period);
      for (const actor of ['vk:27', 'vk:28'] as const) {
        const local = await call(actor, {
          operation: 'local_report',
          chatId: scope.chatId,
          generation: scope.generation,
          period,
          section: 'tokens',
        });
        expect(local).toMatchObject({
          ok: true,
          value: {
            section: 'tokens',
            report: {
              split: global.split,
              from: global.from,
              through: global.through,
              total: { tokens: global.total!.tokens, background: global.total!.background },
            },
          },
        });
      }
    }
    const address = {
      operation: 'local_chat',
      chatId: scope.chatId,
      generation: scope.generation,
    } as const;
    expect(await call('vk:27', address)).toMatchObject({
      ok: true,
      value: { chat: { title: 'Музей' } },
    });
    chatTitles.mockImplementationOnce(async () => {
      life.transaction(scope, (db) =>
        db
          .prepare('DELETE FROM bot_admin_grants WHERE chat_id=? AND user_id=?')
          .run(scope.chatId, 'vk:27'),
      );
      return new Map([[scope.chatId, 'Музей']]);
    });
    expect(await call('vk:27', address)).toEqual({ ok: false, error: 'forbidden' });
    life.apply(
      life.begin(scope.chatId),
      { confidence: 'uncertain', bot: 'unknown' },
      'observation_lost',
    );
    const paused = await report('week');
    expect(
      await call('vk:28', {
        operation: 'local_report',
        chatId: scope.chatId,
        generation: scope.generation,
        period: 'week',
        section: 'tokens',
      }),
    ).toEqual({ ok: false, error: 'forbidden' });
    expect(paused.split.both).toEqual(result.split.both);
    expect(paused.total?.requests).toBe('1');
    expect(
      await call('vk:19', {
        operation: 'report',
        chatId: scope.chatId,
        generation: scope.generation,
        period: 'today',
      }),
    ).toMatchObject({ ok: false, error: 'forbidden' });
  } finally {
    await storage.close();
    authorization.dispose();
    clock.mockRestore();
  }
});

test('владелец и обе локальные роли видят разное число измерений одинаковых средних', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 21, 12));
  const storage = await openStorage(':memory:');
  const ownerId = 'vk:17';
  const authorization = await createAuthorizationService({
    store: storage.authorization,
    config: { ownerId, reasonMaxLength: 100, reasonRetentionDays: 5 },
  });
  const call = cabinetOperations({ storage, ownerId, authorization, group: () => true });
  try {
    for (const [id, waiting, processing] of [
      [1, 1, 1],
      [2, 2, 2],
      [3, 2, 1],
      [4, 0, 1],
    ] as const) {
      const scope = scopeFor(storage, 'vk:' + (2000000000 + id));
      await storage.chats.create(scope, {
        responseMode: 'normal',
        enabled: true,
        createdAt: Date.now(),
      });
      lifecycleBackend(storage).transaction(scope, (db) => {
        expect(
          addChatMetrics(db, scope, Date.now(), 'requests', {
            requests: 2,
            wait_ms: 100 * waiting,
            wait_count: waiting,
            process_ms: id === 4 ? 0 : 250 * processing,
            process_count: processing,
          }),
        ).toBe(true);
        for (const [user, basis] of [
          ['vk:27', 'creator'],
          ['vk:28', 'explicit'],
        ])
          db.prepare(
            'INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?,?,?)',
          ).run(scope.chatId, user, basis, Date.now());
      });
      for (const period of ['today', 'week', 'month', 'year'] as const) {
        const target = { chatId: scope.chatId, generation: scope.generation, period };
        const total = {
          requests: '2',
          waitingMs: waiting === 0 ? null : 100,
          waitingCount: String(waiting),
          processingMs: id === 4 ? 0 : 250,
          processingCount: String(processing),
        };
        expect(await call(ownerId, { operation: 'report', ...target })).toMatchObject({
          ok: true,
          value: { total },
        });
        for (const actor of ['vk:27', 'vk:28'] as const) {
          const local = await call(actor, {
            operation: 'local_report',
            ...target,
            section: 'activity',
          });
          expect(local).toMatchObject({ ok: true, value: { report: { total } } });
          expect(local).not.toHaveProperty('value.report.split');
          const tokens = await call(actor, {
            operation: 'local_report',
            ...target,
            section: 'tokens',
          });
          expect(tokens).not.toHaveProperty('value.report.total.waitingCount');
        }
      }
    }
  } finally {
    clock.mockRestore();
    await storage.close();
  }
});
