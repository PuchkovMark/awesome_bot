import { test, expect, vi } from 'vitest';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import {
  workInterval,
  beginDispatch,
  beginTransmission,
  receiptWork,
  exitWork,
} from '../src/storage/token-work';
import { recordSentModelAttempt } from '../src/storage/chat-request-metrics-store';
import { cabinetReports } from '../src/app/cabinet-reports';

test('время до плана входит в полное, две параллельные ветви не удваивают секунды и не раскрывают содержание', async () => {
  const t = Date.UTC(2026, 11, 22);
  const now = vi.spyOn(Date, 'now').mockReturnValue(t);
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, 'vk:41');
    const db = lifecycleBackend(storage).transaction(scope, (database) => database);
    const budget = tokenBudgetStore(storage);
    db.prepare(
      'INSERT INTO token_work_reports(job_id,chat_id,generation,received_at,started_at,planned_at,confirmed_at,static,pause_ms) VALUES(7,?,?,?,?,?,?,1,100)',
    ).run(scope.chatId, scope.generation, t, t + 5, t + 800, t + 900);
    workInterval(db, scope, 7, 'mode', t + 5, t + 605, 0);
    workInterval(db, scope, 7, 'stage', t + 900, t + 2400, 1);
    workInterval(db, scope, 7, 'tool', t + 1100, t + 1600, 1);
    workInterval(db, scope, 7, 'assembly', t + 2400, t + 2470, 1);
    for (const branch of [1, 2]) {
      now.mockReturnValue(t + 1000);
      const key = 'fake-branch' + branch;
      budget.reserve(scope, false, { purpose: 'direct', input: 200, output: 200, key }, Date.now());
      db.transaction(() =>
        recordSentModelAttempt(db, scope, key, {
          id: 7,
          step: { executor: 'subagent', branch, step: 0 },
        }),
      )();
      db.prepare('UPDATE model_cost_details SET stage=1 WHERE attempt_key=?').run(key);
      now.mockReturnValue(t + 2300);
      budget.reconcile(scope, key, { input: 120, output: 16, reasoningTokens: 3 });
    }
    beginDispatch(db, scope, 7, t + 2500);
    workInterval(db, scope, 7, 'upload', t + 2520, t + 2620);
    beginDispatch(db, scope, 7, t + 2800);
    workInterval(db, scope, 7, 'upload', t + 2820, t + 2890);
    beginTransmission(db, scope, 7, t + 2900);
    receiptWork(db, scope, 7, 'delivered', t + 3000);
    exitWork(db, 7, 'completed', t + 3100);
    now.mockReturnValue(t + 4000);
    const costs = cabinetReports({ storage })(scope, 'today')!.purposes!;
    expect(costs.work).toMatchObject([
      {
        state: 'static',
        outcome: 'delivered',
        waiting: 5,
        mode: 600,
        firstPlan: 900,
        total: 3000,
        pause: 100,
        assembly: 70,
        sends: 2,
        upload: 170,
        delivery: 100,
        stages: [
          {
            number: 1,
            ms: 1500,
            tool: 500,
            rows: [
              { attempts: '2', input: '240', output: '32', reasoning: '6', purpose: 'subagent' },
            ],
          },
        ],
      },
    ]);
    expect(JSON.stringify(costs)).not.toMatch(/fake-branch|job_id|vk:/u);
  } finally {
    await storage.close();
    now.mockRestore();
  }
});
