import { fork, type ChildProcess } from 'node:child_process';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { cabinetBotClient } from '../../backend/src/cabinet-bot';
import { issueSession } from '../../backend/src/session';
import type { UserId } from '../../src/contracts/index';
import type { CabinetQuery } from '../../src/contracts/cabinet-bot';
import { openStorage } from '../helpers/connection-scope';
import { storageFixture } from '../helpers/storage-fixture';
import {
  reportTotals,
  largeGroup,
  smallGroup,
  reportTime,
  seedReport,
} from '../helpers/cabinet-report-fixture';
import { webFixture } from '../helpers/web-cabinet';
import { recordQueueLoad } from '../helpers/queue-load-fixture';

function session(app: Awaited<ReturnType<typeof webFixture>>, actor: UserId) {
  const { token, record } = issueSession(actor, 'mini', reportTime);
  app.store.finishMini(token, reportTime + 60000, record);
  return async (query: CabinetQuery) => {
    const start = performance.now();
    const response = await fetch(app.base + '/api/cabinet', {
      method: 'POST',
      headers: {
        origin: app.config.origin,
        'Content-Type': 'application/json',
        authorization: 'Bearer ' + token,
      },
      body: JSON.stringify(query),
    });
    const body: unknown = await response.json();
    return { status: response.status, ms: Math.round(performance.now() - start), body };
  };
}

function snapshot(path: string) {
  const db = new Database(path, { readonly: true });
  try {
    const hash = createHash('sha256');
    for (const table of [
      'messages',
      'chat_summaries',
      'chat_summary_sources',
      'chat_metrics_buckets',
      'chat_metrics_attempts',
      'model_cost_details',
    ]) {
      for (const row of db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').iterate())
        hash.update(JSON.stringify(row));
    }
    return hash.digest('hex');
  } finally {
    db.close();
  }
}

function peakKiB(child: ChildProcess) {
  if (process.platform !== 'linux') return;
  return Number(
    readFileSync('/proc/' + child.pid + '/status', 'utf8').match(/VmHWM:\s+(\d+)/)?.[1],
  );
}

async function measure(
  child: ChildProcess,
  actor: string,
  read: ReturnType<typeof session>,
  query: Extract<CabinetQuery, { operation: 'report' | 'local_report' }>,
  second: ReturnType<typeof session>,
) {
  // Таймер HTTP работает в родительском процессе, пока SQLite занята в дочернем.
  const started = once(child, 'message', { signal: AbortSignal.timeout(5000) });
  const [report, list] = await Promise.all([
    read(query),
    started.then(([state]) => {
      expect(state).toBe('started');
      return second({ operation: 'chats' });
    }),
  ]);
  await recordQueueLoad({
    name: 'cabinet-reports',
    period: query.period,
    chat: query.chatId,
    actor,
    section: query.operation === 'report' ? 'full' : query.section,
    report: report.status,
    reportMs: report.ms,
    list: list.status,
    listMs: list.ms,
    peakKiB: peakKiB(child),
  });
  expect(report.status).toBe(200);
  expect(list.status).toBe(200);
  expect(report.ms).toBeLessThan(4000);
  expect(list.ms).toBeLessThan(4000);
  expect(list.body).toMatchObject({
    chats: expect.arrayContaining([
      expect.objectContaining({ chatId: query.chatId, generation: query.generation }),
    ]),
  });
  return report.body;
}

async function seedGroups(path: string) {
  const storage = await openStorage(path);
  try {
    const small = await seedReport(storage, smallGroup);
    const large = await seedReport(storage, largeGroup);
    return [small, large] as const;
  } finally {
    await storage.close();
  }
}

test.each(['today', 'month'] as const)(
  'отчёт и одновременное чтение списка из другой сессии, %s',
  async (period) => {
    const files = storageFixture();
    const socket = join(files.directory, 'cabinet.sock');
    try {
      const app = await webFixture({ cabinet: cabinetBotClient(socket), clock: () => reportTime });
      try {
        const groups = await seedGroups(files.path);
        const before = snapshot(files.path);
        const child = fork(
          'tests/helpers/cabinet-report-process.mjs',
          [files.path, socket, String(reportTime)],
          { execArgv: [] },
        );
        const exited = once(child, 'exit');
        try {
          const signal = AbortSignal.timeout(15000);
          expect((await once(child, 'message', { signal }))[0]).toBe('ready');
          const owner = session(app, 'vk:17');
          const second = session(app, 'vk:17');

          const creator = session(app, 'vk:31');
          const admin = session(app, 'vk:32');
          const { activity, tokens, rows } = reportTotals(period);
          for (const { target, expected } of groups) {
            const purposes = { summary: expected, rows };
            const full = { operation: 'report', ...target, period } as const;
            const local = { ...full, operation: 'local_report' } as const;
            for (const [role, member] of [
              ['creator', creator],
              ['admin', admin],
            ] as const) {
              const complete = await measure(child, 'owner', owner, full, second);
              expect(complete).toMatchObject({ period, total: { ...activity, tokens }, purposes });
              const work = await measure(
                child,
                role,
                member,
                { ...local, section: 'activity' },
                second,
              );
              expect(work).toMatchObject({
                section: 'activity',
                report: { period, total: activity },
              });
              expect(work).not.toHaveProperty('report.purposes');
              const cost = await measure(
                child,
                role,
                member,
                { ...local, section: 'tokens' },
                second,
              );
              expect(cost).toMatchObject({
                section: 'tokens',
                report: { period, total: { tokens }, purposes },
              });
            }
          }
          const target = groups[1].target;
          const messages = await creator({
            operation: 'members',
            section: 'messages',
            ...target,
            period,
            view: 'local',
          });
          expect(messages.status).toBe(200);
          expect(messages.body).toMatchObject({
            messageTimeline: { total: { count: period === 'today' ? 2160 : 40207 } },
          });
          const local = {
            operation: 'local_report',
            ...target,
            period,
            section: 'tokens',
          } as const;
          for (const denied of [
            await session(app, 'vk:34')(local),
            await session(app, 'vk:33')(local),
          ]) {
            expect(denied.status).toBe(403);
            expect(denied.body).not.toHaveProperty('report');
          }
          const stale = await owner({
            operation: 'report',
            ...target,
            generation: target.generation + 1,
            period,
          });
          expect(stale.status).toBe(409);
          expect(stale.body).not.toHaveProperty('total');
        } finally {
          if (child.connected) child.disconnect();
          const stop = setTimeout(() => child.kill('SIGKILL'), 1000);
          await exited;
          clearTimeout(stop);
        }
        expect(child.exitCode).toBe(0);
        expect(snapshot(files.path)).toBe(before);
      } finally {
        await app.close();
      }
    } finally {
      files.cleanup();
    }
  },
);
