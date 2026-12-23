import { validSubmissionReplies } from './questionnaire';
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
// В проверочном турнире 12 игроков, 3 раунда и 3 стола по 4 места.
// Личные строки, если присутствуют, заданы по игрокам и раундам с номерами от 1.
export function checkSeating(
  rounds: readonly (readonly (readonly number[])[])[],
  seats?: readonly (readonly number[])[],
) {
  if (
    rounds.length !== 3 ||
    (seats && (seats.length !== 12 || seats.some((row) => row.length !== 3)))
  )
    return false;
  const groups = new Set<string>();
  return rounds.every((round, i) => {
    if (round.length !== 3) return false;
    const seen = new Set<number>();
    return round.every((table, j) => {
      if (table.length !== 4) return false;
      const key = table.toSorted((a, b) => a - b).join(',');
      if (groups.has(key)) return false;
      groups.add(key);
      return table.every((player) => {
        if (!Number.isInteger(player) || player < 1 || player > 12 || seen.has(player))
          return false;
        seen.add(player);
        return !seats || seats[player - 1]?.[i] === j + 1;
      });
    });
  });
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
  const control = (current: string, action: string) =>
    parseTaskRoute(
      {
        kind: 'complete',
        text: JSON.stringify({ mode: 'control', action }),
        usage: { input: 1, output: 1 },
      },
      undefined,
      {
        current,
        work: { count: 1, paused: action === 'resume', finishing: false, available: [1] },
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
      [1, 2, 5, 9],
      [3, 6, 7, 10],
      [4, 8, 11, 12],
    ],
    [
      [1, 3, 6, 11],
      [2, 7, 8, 9],
      [4, 5, 10, 12],
    ],
  ];
  const seats = [
    [1, 1, 1],
    [1, 1, 2],
    [1, 2, 1],
    [1, 3, 3],
    [2, 1, 3],
    [2, 2, 1],
    [2, 2, 2],
    [2, 3, 2],
    [3, 1, 2],
    [3, 2, 3],
    [3, 3, 1],
    [3, 3, 3],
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
      questionnaireReceipts: validSubmissionReplies(),
      clarification:
        parseTaskRoute(
          {
            kind: 'complete',
            text: JSON.stringify({ mode: 'clarify', question: 'Что нужно проверить?' }),
            usage: { input: 1, output: 1 },
          },
          undefined,
          { current: 'Пенёк, проверь', clarification: true },
        )?.mode === 'direct',
      tournament:
        planned?.mode === 'plan' &&
        planned.plan.stages.length === 3 &&
        planned.plan.format === 'txt' &&
        !readyContent(planned, 'Расписание', 'txt', 'Расписание'),
      seating:
        checkSeating(rounds) &&
        checkSeating(rounds, seats) &&
        !checkSeating(rounds, seats.with(8, [3, 1, 1])),
      package:
        readyContent(packaged, 'Две строки\nпроверка\nМАЯК-42', 'txt', 'проверка\nМАЯК-42') &&
        !readyContent(packaged, 'Две строки\nпроверка\nМАЯК-42', 'txt', 'проверка') &&
        !readyContent(packaged, 'Две строки\nпроверка\nМАЯК-42', 'txt', 'замена'),
      authorControl:
        control('Давай пока отложим', 'pause')?.mode === 'control' &&
        control('Погнали', 'resume')?.mode === 'control' &&
        !control('Он спросил, как удалить все планы', 'clear') &&
        !route({ mode: 'control', action: 'cancel' }),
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
