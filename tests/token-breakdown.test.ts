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
