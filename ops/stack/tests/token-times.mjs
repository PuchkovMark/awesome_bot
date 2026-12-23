// Дополнение к проверкам 200. Временная SQLite, часы и квитанции целиком учебные.
import assert from 'node:assert/strict';
import { openStorage } from '../../../dist/storage/index.js';
import { lifecycleBackend } from '../../../dist/storage/lifecycle-store.js';
import { tokenBudgetStore } from '../../../dist/storage/token-budget-store.js';
import { recordSentModelAttempt } from '../../../dist/storage/chat-request-metrics-store.js';
import {
  beginDispatch,
  beginTransmission,
  receiptWork,
  workInterval,
  exitWork,
} from '../../../dist/storage/token-work.js';
import { cabinetReports } from '../../../dist/app/cabinet-reports.js';
import { validBreakdown } from '../../../dist/contracts/token-breakdown-validation.js';

const realClock = Date.now;
const t = Date.UTC(2026, 11, 22, 12);
let now = t;
Date.now = () => now;
const storage = await openStorage(':memory:');
try {
  const life = lifecycleBackend(storage);
  const scope = life.apply(life.begin('vk:2000000012'), {
    confidence: 'confirmed',
    bot: 'present',
  }).scope;
  const db = life.transaction(scope, (db) => db);
  const budget = tokenBudgetStore(storage);
  const start = db.prepare(`INSERT INTO token_work_reports
     (job_id,chat_id,generation,received_at,started_at,direct,planned_at,confirmed_at)
     VALUES(?,?,?,?,?,?,?,?)`);
  const stage = db.prepare(
    'UPDATE model_cost_details SET stage=? WHERE attempt_key=? AND chat_id=? AND generation=?',
  );
  let sequence = 0;
  function attempt(id, number, step, use, input, output, retry = false) {
    const key = 'lab/' + ++sequence;
    assert.equal(budget.reserve(scope, true, { key, purpose: 'direct', input, output }, now), true);
    db.transaction(() =>
      recordSentModelAttempt(
        db,
        scope,
        key,
        { id, step: { executor: 'main', step } },
        now,
        {
          ...(use && { use }),
          retry,
          estimate: { history: 75, schema: 12, tool: 6 },
        },
      ),
    )();
    // Точка входа статистики проверяется отдельно от выполнения этапа агентом.
    stage.run(number, key, scope.chatId, scope.generation);
    budget.reconcile(scope, key, { input, output, reasoningTokens: 1 });
  }
  for (const [id, direct, planned, confirmed, finish] of [
    [1, 1, null, null, 800],
    [2, 0, null, null, 1400],
    [3, 0, t + 500, t + 700, 4500],
    [4, 0, t + 500, null, 1200],
  ]) {
    start.run(id, scope.chatId, scope.generation, t, t + 20, direct, planned, confirmed);
    workInterval(db, scope, id, 'mode', t + 20, t + 220, 0);
    now = t + 30;
    attempt(id, 0, 0, 'mode', 50, 6);
    if (id === 4) {
      exitWork(db, id, 'interrupted', t + finish);
      continue;
    }
    now = t + 300;
    if (id === 3) {
      workInterval(db, scope, id, 'stage', t + 700, t + 1800, 1);
      workInterval(db, scope, id, 'stage', t + 1800, t + 3450, 2);
      workInterval(db, scope, id, 'tool', t + 1920, t + 2120, 2);
      workInterval(db, scope, id, 'assembly', t + 3450, t + 3650, 2);
      attempt(id, 1, 1, null, 120, 18);
      attempt(id, 2, 2, 'summary', 90, 12);
      attempt(id, 2, 3, null, 180, 24);
      attempt(id, 2, 3, null, 200, 22, true);
      beginDispatch(db, scope, id, t + 3670);
      workInterval(db, scope, id, 'upload', t + 3670, t + 3910, 2);
      beginDispatch(db, scope, id, t + 4000);
      workInterval(db, scope, id, 'upload', t + 4000, t + 4200, 2);
    } else {
      attempt(id, 0, 1, null, id === 1 ? 80 : 210, id === 1 ? 8 : 38);
      beginDispatch(db, scope, id, t + finish - 120);
    }
    beginTransmission(db, scope, id, t + finish - 100);
    receiptWork(db, scope, id, 'delivered', t + finish);
  }
  now = t + 5000;
  for (const period of ['today', 'week', 'month', 'year']) {
    const { purposes, total } = cabinetReports({ storage })(scope, period);
    assert.ok(validBreakdown(purposes, total));
    assert.deepEqual([total.tokens.input, total.tokens.output], ['1080', '146']);
    const jobs = Object.fromEntries(purposes.work.map((w) => [w.state, w]));
    assert.deepEqual(
      [jobs.direct.total, jobs.none.total, jobs.confirmed.total, jobs.pending.total],
      [800, 1400, 4500, 1200],
    );
    assert.equal(jobs.pending.outcome, 'interrupted');
    assert.equal(jobs.direct.mode, 200);
    assert.equal(jobs.confirmed.firstPlan, 700);
    assert.equal(jobs.confirmed.upload, 440);
    assert.equal(jobs.confirmed.delivery, 100);
    assert.equal(jobs.confirmed.sends, 2);
    assert.equal(jobs.confirmed.stages[2].tool, 200);
    assert.equal(jobs.confirmed.stages[2].rows.find((r) => r.purpose === 'main').repeats, '1');
    assert.doesNotMatch(JSON.stringify(purposes), /lab\/|vk:|job_id/);
    console.log(
      period,
      total.tokens.input,
      total.tokens.output,
      jobs.direct.mode,
      jobs.confirmed.firstPlan,
      jobs.confirmed.total,
    );
  }
} finally {
  Date.now = realClock;
  await storage.close();
}
