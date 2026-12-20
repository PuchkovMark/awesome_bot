import { parseTaskRoute, readyContent } from '../core/agent-loop/task-choice';
import { deepSeekWindow, fitModelWindow } from '../core/context/model-window';
import { workingSet } from '../core/context/working-set';
import { assembleTask, planText, validPlan, type TaskSnapshot } from '../core/agent-loop/long-task';
import type { EvaluationResult } from './types';

function localCheck(scenarioId: string, checks: Record<string, boolean>): EvaluationResult {
  return {
    scenarioId,
    scenarioRevision: 1,
    model: null,
    prompt: null,
    reason: null,
    outcome: Object.values(checks).every(Boolean) ? 'passed' : 'failed',
    criteria: Object.entries(checks).map(([id, ok]) => ({
      id,
      outcome: ok ? 'passed' : 'failed',
      reason: ok ? 'matched' : 'mismatch',
    })),
  };
}
export function longTaskChecks() {
  const plan = { title: 'Отчёт', stages: ['Сбор', 'Проверка', 'Подсчёт', 'Вывод'] };
  const task: TaskSnapshot = {
    plan,
    revision: 1,
    completed: 0,
    state: 'active',
    question: null,
    clarification: null,
    steps: 1,
    attempts: 1,
    allowed: 6,
    expires: 86400000,
    sources: [1],
    sections: [],
  };
  const stages = ['Начало 271.', 'Поправка 209 вместо 212.', 'Итого 480.', 'Конец.'];
  const route = (value: unknown, current = '') =>
    parseTaskRoute(
      {
        kind: 'complete',
        text: JSON.stringify(value),
        usage: { input: 1, output: 1 },
      },
      undefined,
      { current },
    );
  const planned = route({
    mode: 'plan',
    plan: { title: 'Турнир', stages: ['Расписание', 'Рассадка', 'Сверка'], format: 'txt' },
  });
  const amendment = parseTaskRoute(
    {
      kind: 'complete',
      text: JSON.stringify({
        mode: 'update',
        redo: [1, 3],
        plan: { title: 'Турнир', stages: ['Расписание', 'Рассадка', 'Сверка'] },
      }),
      usage: { input: 1, output: 1 },
    },
    {
      title: 'Турнир 19:00–21:00',
      stages: ['Начало в 19:00', 'Рассадка', 'Сверка'],
      format: 'txt',
    },
  );
  const packaged = route(
    { mode: 'package', source: 'current', format: 'txt' },
    'Две строки\nпроверка\nМАЯК-42',
  );
  const rounds = [
    [
      [1, 2, 3, 4],
      [5, 6, 7, 8],
      [9, 10, 11, 12],
    ],
    [
      [4, 8, 9, 10],
      [1, 2, 7, 11],
      [3, 5, 6, 12],
    ],
    [
      [1, 3, 5, 9],
      [4, 8, 11, 12],
      [2, 6, 7, 10],
    ],
  ];
  const versions = [planText(task)];
  const partial = [];
  for (const text of stages) {
    partial.push(assembleTask(task));
    task.sections.push(text);
    task.completed++;
    task.steps++;
    task.revision++;
    if (task.completed === stages.length) task.state = 'ready';
    versions.push(planText(task));
  }
  const final = assembleTask(task);
  const book = workingSet(() => true);
  const filler = ' обычная строка журнала '.repeat(32000);
  const ref = book.observe('history_read', stages.join(filler));
  const excerpts = book.read(JSON.stringify({ ref, quotes: stages }));
  const projection = book.select(stages.join(filler));
  return [
    localCheck('long-task-progress', {
      tournament:
        planned?.mode === 'plan' &&
        planned.plan.stages.length === 3 &&
        planned.plan.format === 'txt' &&
        !readyContent(planned, 'Расписание', 'txt', 'Расписание'),
      seating:
        rounds.every(
          (r) =>
            r.flat().length === 12 &&
            new Set(r.flat()).size === 12 &&
            r.flat().every((n) => n >= 1 && n <= 12),
        ) && new Set(rounds.flat().map((t) => t.join(','))).size === 9,
      package:
        readyContent(packaged, 'Две строки\nпроверка\nМАЯК-42', 'txt', 'проверка\nМАЯК-42') &&
        !readyContent(packaged, 'Две строки\nпроверка\nМАЯК-42', 'txt', 'проверка') &&
        !readyContent(packaged, 'Две строки\nпроверка\nМАЯК-42', 'txt', 'замена'),
      rejectedChoice:
        !route({ mode: 'plan', plan: { title: 'Нет этапов', stages: [] } }) &&
        !route({ mode: 'direct', tools: ['create_file'] }),
      correction:
        amendment?.mode === 'update' &&
        amendment.redo.join(',') === '1,3' &&
        !planText({
          ...task,
          plan: amendment.plan,
          sections: ['', 'Столы'],
          completed: 1,
          previousSection: '19:00–21:00',
        }).includes('19:00') &&
        planText({
          ...task,
          completed: 1,
          state: 'active',
          sections: ['', 'Сохранённый раздел'],
        }).includes('🔄 Сбор') &&
        planText({
          ...task,
          completed: 1,
          state: 'active',
          sections: ['', 'Сохранённый раздел'],
        }).includes('✅ Проверка'),
      ordinary: !validPlan({ title: 'Сразу', stages: ['Один ответ'] }, 5),
      completed: versions.every(
        (v, i) => v.includes(i + ' из 4') && v.split('✅').length === i + 1,
      ),
      drafts: partial.every((s) => s === undefined) && versions.every((v) => !v.includes('271')),
      assembled:
        !!final &&
        stages.every(
          (s, i) =>
            final.split(s).length === 2 && (!i || final.indexOf(s) > final.indexOf(stages[i - 1]!)),
        ),
    }),
    localCheck('window-selected-sources', {
      generation:
        fitModelWindow({ ...deepSeekWindow, input: 616001, requestedOutput: 384000 }) === 383999,
      short:
        fitModelWindow({
          ...deepSeekWindow,
          input: 5000,
          requestedOutput: 16384,
          remaining: 5100,
        }) === 100,
      correction:
        amendment?.mode === 'update' &&
        amendment.redo.join(',') === '1,3' &&
        !planText({
          ...task,
          plan: amendment.plan,
          sections: ['', 'Столы'],
          completed: 1,
          previousSection: '19:00–21:00',
        }).includes('19:00') &&
        !!excerpts &&
        stages.every((s) => projection.includes(s)) &&
        !projection.includes('строка журнала'),
      rejected: !book.read(JSON.stringify({ ref, quotes: ['Цена 300.'] })),
    }),
  ];
}
