import { expect, test, vi } from 'vitest';
import { openStorage } from '../../src/storage/index';
import { createChatQueue } from '../../src/core/chat-queue/service';
import { queueConfig } from '../../src/core/chat-queue/validation';
import { createTraceMaintenance } from '../../src/core/response-tracing/diagnostics';
import { scopeFor } from '../helpers/connection-scope';
import { queueMessage, flushQueue } from '../helpers/chat-queue';
import { storageFixture } from '../helpers/storage-fixture';
import { summarizeDurations, recordQueueLoad } from '../helpers/queue-load-fixture';
test('крупные трассировки, четыре чата и очистка укладываются в владение', async () => {
  const f = storageFixture(),
    s = await openStorage(f.path);
  const config = queueConfig({ maxQueuedTotal: 200, maxQueuedPerChat: 40 });
  let completed = 0,
    maxWriteMs = 0;
  const scopes = Array.from({ length: 4 }, (_, i) => scopeFor(s, 'vk:trace' + i));
  const q = createChatQueue({
    storage: s,
    tracing: { messageRetentionDays: 30 },
    config,
    handler: async (w) => {
      const started = performance.now();
      w.recordTrace({
        prompt: { area: 'global', kind: 'system_prompt', key: 'load', version: 1 },
        context: {
          version: { area: 'global', kind: 'system_prompt', key: 'load', version: 1 },
          cutoffId: w.messageId,
          messageIds: Array.from({ length: 3500 }, (_, i) => Number.MAX_SAFE_INTEGER - i),
          layerBytes: { system: 1, environment: 1, messages: 1 },
          estimatedTokens: 1,
          scanned: 3500,
          historyTruncated: true,
          reply: 'none',
          absentLayers: ['persona'],
        },
      });
      maxWriteMs = Math.max(maxWriteMs, performance.now() - started);
      completed++;
      return 'completed';
    },
  });
  try {
    await q.start();
    for (let i = 0; i < 100; i++) {
      const scope = scopes[i % 4]!;
      const r = await q.admit(scope, queueMessage(scope.chatId, String(i)), () => true);
      expect(r.status).toBe('queued');
    }
    for (let i = 0; i < 20; i++) await flushQueue();
    expect(completed).toBe(100);
    await q.stop();
    expect(q.traceStats().trace_write_failed).toBe(0);
    const metrics = q.traceStats();
    const m = createTraceMaintenance(s);
    let deleted = 0,
      maxPruneMs = 0;
    for (const scope of scopes) {
      const row = await s.traces.last(scope);
      expect(Buffer.byteLength(JSON.stringify(row?.payload))).toBeGreaterThan(59000);
      const started = performance.now();
      deleted += m.prune(scope, Date.now() + 8 * 86400000, 100).deleted;
      maxPruneMs = Math.max(maxPruneMs, performance.now() - started);
    }
    expect(deleted).toBe(100);
    expect(q.traceStats()).toEqual(metrics);
    expect(maxWriteMs).toBeLessThan(config.renewIntervalMs);
    expect(maxPruneMs).toBeLessThan(config.renewIntervalMs);
    await recordQueueLoad({ tracing: true, completed, maxWriteMs, maxPruneMs, deleted });
  } finally {
    await q.stop();
    await s.close();
    f.cleanup();
  }
});

test('один поток пропусков с диагностикой и без неё сохраняет решение и журнал', async () => {
  const { queueBackend } = await import('../../src/storage/queue-registry');
  const routing = await import('../../src/storage/routing-diagnostics');
  const { default: Database } = await import('better-sqlite3');
  const config = queueConfig();
  const count = 400;
  for (const tracing of [false, true]) {
    const f = storageFixture(),
      s = await openStorage(f.path),
      db = new Database(f.path);
    const scope = scopeFor(s, 'vk:load'),
      q = queueBackend(s);
    await s.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: 0 });
    q.acquire('load', 60000, 5000);
    const samples: number[] = [];
    if (!tracing) vi.spyOn(routing, 'recordRouting').mockImplementation(() => {});
    try {
      for (let i = 0; i < count; i++) {
        const message = {
          ...queueMessage(scope.chatId, String(i)),
          isGroupChat: true,
          senderBot: false,
          timestamp: Date.now(),
        };
        const start = performance.now();
        const r = q.admitRouted(
          'load',
          scope,
          message,
          () => ({ route: null, reason: 'not_addressed' }),
          config,
        );
        samples.push(performance.now() - start);
        expect(r.admission.status).toBe('not_needed');
      }
      expect(q.take('load')).toBeNull();
      expect(db.prepare('SELECT count(*) FROM messages').pluck().get()).toBe(count);
      expect(db.prepare('SELECT count(*) FROM routing_diagnostics').pluck().get()).toBe(
        tracing ? count : 0,
      );
      const bytes = db
        .prepare("SELECT sum(payload) FROM dbstat WHERE name LIKE 'routing_%'")
        .pluck()
        .get();
      await recordQueueLoad({ routing: tracing, count, bytes, ...summarizeDurations(samples) });
    } finally {
      vi.restoreAllMocks();
      q.release('load');
      db.close();
      await s.close();
      f.cleanup();
    }
  }
});
