import { seedReport, reportTime, smallGroup, reportTotals } from './helpers/cabinet-report-fixture';
import { test, expect, vi } from 'vitest';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { addChatMetrics } from '../src/storage/chat-request-metrics-store';
import { cabinetReports } from '../src/app/cabinet-reports';
import { cabinetPeriods } from '../src/contracts/cabinet-reports';
import { cabinetReportSection } from '../src/contracts/cabinet-report-section';

test('назначения попыток, исторический остаток, резерв и неполная квитанция на границе суток UTC', async () => {
  const at = Date.UTC(2026, 11, 22);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(at - 100);
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, 'vk:2000000083');
    await storage.chats.create(scope, {
      enabled: true,
      responseMode: 'normal',
      createdAt: at - 100,
    });
    const reports = cabinetReports({ storage });
    const db = lifecycleBackend(storage).transaction(scope, (database) => database);
    db.prepare("UPDATE chat_connections SET creator_id='vk:83' WHERE chat_id=?").run(scope.chatId);
    const budget = tokenBudgetStore(storage);
    const reserve = (key: string) =>
      expect(
        budget.reserve(scope, true, { key, input: 100, output: 50, purpose: 'direct' }, Date.now()),
      ).toBe(true);
    reserve('earlier');
    budget.meter(scope, 'earlier', { use: 'mode' }).sent?.();
    budget.reconcile(scope, 'earlier', { input: 42, output: 9 });
    clock.mockReturnValue(at + 5000);
    reserve('unsent');
    for (const [i, use] of (['mode', 'recap', 'summary', 'recap'] as const).entries()) {
      const key = 'test' + i;
      reserve(key);
      const receipt = budget.meter(scope, key, { use, retry: i === 3 });
      receipt.sent?.();
      receipt.sent?.();
      const usage = { input: i === 3 ? null : 5, output: i === 1 ? null : 6, reasoningTokens: 3 };
      budget.reconcile(scope, key, usage);
      budget.reconcile(scope, key, usage);
    }
    db.transaction(() =>
      addChatMetrics(db, scope, Date.now(), 'main', {
        attempts: 1,
        input_tokens: 8,
        output_tokens: 10,
      }),
    )();
    for (const period of cabinetPeriods) {
      const data = reports(scope, period)!;
      const { rows, summary } = data.purposes!;
      expect(summary?.confirmed).toBe('0');
      expect(rows.find((r) => r.purpose === 'legacy')).toMatchObject({
        input: '8',
        output: '10',
        attempts: '1',
      });
      expect(rows.find((r) => r.purpose === 'recap')).toMatchObject({
        attempts: '2',
        unknownInput: '1',
        unknownOutput: '1',
        repeats: '1',
        reasoning: '3',
      });
      for (const key of ['input', 'output', 'unknownInput', 'unknownOutput'] as const)
        expect(rows.reduce((n, row) => n + BigInt(row[key]), 0n)).toBe(
          BigInt(data.total!.tokens[key]),
        );
      expect(data.total?.tokens.input).toBe(period === 'today' ? '23' : '65');
      const local = cabinetReportSection(data, 'tokens');
      expect(JSON.stringify(local)).not.toContain('vk:');
      expect(JSON.stringify(local)).not.toContain('test0');
      expect(JSON.stringify(cabinetReportSection(data, 'activity'))).not.toContain('purposes');
    }
  } finally {
    await storage.close();
    clock.mockRestore();
  }
});

test('сводки охватывают доступные источники один раз, независимо от периода расходов', async () => {
  const storage = await openStorage(':memory:');
  try {
    const { target, expected, ids, time } = await seedReport(storage, smallGroup);
    const reports = cabinetReports({ storage, clock: () => reportTime });
    for (const period of ['today', 'month'] as const) {
      const { activity, tokens, rows } = reportTotals(period);
      const report = reports(target, period)!;
      expect(report.total).toMatchObject({ ...activity, tokens });
      expect(report.purposes).toMatchObject({ rows, summary: expected });
      expect(report.points.some((p) => p.requests === '0')).toBe(true);
      expect(report.points.some((p) => p.requests === null)).toBe(period === 'month');
    }
    const summary = () => reports(target, 'today')?.purposes?.summary;
    const db = lifecycleBackend(storage).transaction(scopeFor(storage, smallGroup), (db) => db);
    db.prepare(
      'INSERT INTO history_retention_boundaries(chat_id,generation,cleared_through) VALUES(?,?,?)',
    ).run(target.chatId, target.generation, ids[0]);
    expect(summary()?.pending).toBe(1);
    db.prepare(
      "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES('hide',?,?,'vk:31','e',0)",
    ).run(target.chatId, target.generation);
    db.prepare("INSERT INTO personal_hidden_messages VALUES(?,'hide',0)").run(ids[7]);
    expect(summary()).toMatchObject({ pending: 0, reason: 'ready' });
    db.prepare("UPDATE chat_summaries SET recap_format=1 WHERE level='rolling'").run();
    db.prepare("UPDATE chat_summaries SET text=NULL WHERE level='day'").run();
    expect(summary()).toMatchObject({
      pending: 3,
      readyThrough: time(4),
      ready: { fragment: 1, day: 0, rolling: 0 },
    });
    db.prepare('DELETE FROM chat_summary_sources WHERE message_id=?').run(ids[2]);
    expect(summary()).toMatchObject({
      pending: 6,
      readyThrough: null,
      ready: { fragment: 0, day: 0, rolling: 0 },
    });
    db.prepare("UPDATE chat_summaries SET text='Готово' WHERE level='day'").run();
    expect(summary()?.pending).toBe(3);
    db.prepare('INSERT INTO history_retention_policy VALUES(1,?)').run(reportTime - time(3));
    expect(summary()).toMatchObject({ pending: 3, readyThrough: null });
    db.prepare("INSERT INTO personal_hidden_messages VALUES(?,'hide',0)").run(ids[4]);
    expect(summary()?.pending).toBe(2);
    expect(() => reports({ ...target, generation: target.generation + 1 }, 'month')).toThrow(
      expect.objectContaining({ code: 'stale_scope' }),
    );
  } finally {
    await storage.close();
  }
});
