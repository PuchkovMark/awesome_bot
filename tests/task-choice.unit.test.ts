import { expect, test } from 'vitest';
import {
  choiceRequest,
  inspectTaskChoice,
  parseTaskRoute,
  readyContent,
  selectedText,
} from '../src/core/agent-loop/task-choice';
import { taskPolicy } from '../src/app/long-task-runner';

const original = '  Чай  \r\n\r\n Кофе \n';
function choose(current: string, reply?: string, markers: Record<string, unknown> = {}) {
  return parseTaskRoute(
    {
      kind: 'complete',
      text: JSON.stringify({
        mode: 'package',
        format: 'txt',
        source: reply === undefined ? 'current' : 'reply',
        ...markers,
      }),
      usage: { input: 1, output: 1 },
    },
    undefined,
    { current, ...(reply !== undefined && { reply }) },
  );
}

test.each(['current', 'reply'] as const)(
  'выбор читает и середину %s отдельно от инструкций',
  (key) => {
    const edge = 'я'.repeat(2500);
    const request = (middle: string) =>
      choiceRequest({
        sessionId: 's',
        signal: new AbortController().signal,
        current: 'Задача',
        reply: 'Цитата',
        [key]: edge + middle + edge,
      });
    const plan = request('Покажи этапы');
    expect(plan.messages).not.toEqual(request('Сохрани готовый текст').messages);
    expect(JSON.parse(plan.messages[0]!.text!)[key]).toEqual(edge + 'Покажи этапы' + edge);
    expect(plan.system).not.toContain(edge);
    expect(plan.tools).toBeUndefined();
  },
);

test.each([false, true])('выбранные байты не зависят от аргумента модели, цитата %s', (reply) => {
  const current = reply ? 'Сохрани всё' : 'Сохрани обе строки:\r\n' + original;
  const source = reply ? original : current;
  const route = choose(current, reply ? original : undefined)!;
  expect(route.mode).toBe('package');
  expect(JSON.stringify(route)).not.toContain('Кофе');
  const restored = JSON.parse(JSON.stringify(route));
  expect(readyContent(restored, source, 'txt', original)).toBe(true);
  for (const changed of [
    'Чай',
    original.trim(),
    original.replace('Кофе', 'Каша'),
    original.replaceAll('\r', ''),
    original + '!',
  ])
    expect(readyContent(restored, source, 'txt', changed)).toBe(false);
  expect(readyContent(restored, source + '!', 'txt', original)).toBe(false);
  expect(readyContent(restored, undefined, 'txt', original)).toBe(false);
  expect(readyContent({ ...restored, span: undefined }, source, 'txt', original)).toBe(false);
});
test('однозначный фрагмент, повторные границы и отсутствующий оригинал', () => {
  const part = choose('Только среднюю строку', 'Чай\n  Кофе  \nВода', {
    begin: '  Кофе',
    through: 'фе  ',
  })!;
  expect(selectedText(part, 'Чай\n  Кофе  \nВода')).toBe('  Кофе  ');
  expect(choose('Часть', 'Чай и Чай', { begin: 'Чай' })?.mode).toBe('clarify');
  expect(choose('Часть', 'Чай', { through: 'Сок' })?.mode).toBe('clarify');
  expect(choose('Часть', 'Чай', { span: { start: 0, end: 1 } })).toBeUndefined();
  expect(choose('Сохрани туда')?.mode).toBe('clarify');
  expect(choose('Сохрани', '')?.mode).toBe('clarify');
});

test('одинаковые условия для выбора режима и выдачи файлов, продолжение без нового выбора', () => {
  const ordinary = {
    initiative: false,
    recap: false,
    voice: false,
    continued: false,
    selector: true,
    inputLimit: 24576,
  };
  expect(taskPolicy(ordinary)).toEqual({ eligible: true, select: true, create: true });
  expect(taskPolicy({ ...ordinary, inputLimit: 24575 })).toEqual({
    eligible: false,
    select: false,
    create: true,
  });
  expect(taskPolicy({ ...ordinary, selector: false })).toEqual({
    eligible: true,
    select: false,
    create: true,
  });
  expect(taskPolicy({ ...ordinary, continued: true, inputLimit: 24575 })).toEqual({
    eligible: true,
    select: false,
    create: false,
  });
  for (const flag of ['initiative', 'recap', 'voice'])
    expect(taskPolicy({ ...ordinary, [flag]: true })).toEqual({
      eligible: false,
      select: false,
      create: false,
    });
});

test('при поправке нужны свежие заголовки в прежнем порядке и тот же формат', () => {
  const active = {
    title: 'Турнир в 19:00',
    stages: ['Старт в 19:00', 'Проверка'],
    format: 'txt' as const,
  };
  const plan = { title: 'Турнир', stages: ['Расписание', 'Проверка'] };
  const parse = (replacement?: unknown) =>
    parseTaskRoute(
      {
        kind: 'complete',
        text: JSON.stringify({ mode: 'update', redo: [1, 2], plan: replacement }),
        usage: { input: 1, output: 1 },
      },
      active,
    );
  expect(parse(plan)).toMatchObject({ mode: 'update', plan });
  for (const other of [
    undefined,
    { ...plan, format: 'pdf' },
    { ...plan, stages: [...plan.stages, 'Доставка'] },
    { ...plan, stages: ['А', 'А'] },
    { ...plan, standalone: 'да' },
  ])
    expect(parse(other)).toBeUndefined();
});

test('причины отказа при выборе режима отделены от уточнения и решения', () => {
  const usage = { input: 1, output: 1 };
  expect(inspectTaskChoice(undefined).outcome).toBe('unavailable');
  expect(inspectTaskChoice({ kind: 'empty', finishReason: 'length', usage }).outcome).toBe(
    'length',
  );
  expect(inspectTaskChoice({ kind: 'empty', finishReason: 'stop', usage }).outcome).toBe('empty');
  expect(inspectTaskChoice({ kind: 'tool_calls', calls: [], text: null, usage }).outcome).toBe(
    'tool_calls',
  );
  const check = (text: string) => inspectTaskChoice({ kind: 'complete', text, usage }).outcome;
  expect(check('{')).toBe('invalid_json');
  expect(check('{"mode":"plan"}')).toBe('invalid_shape');
  expect(check('{"mode":"direct","extra":1}')).toBe('invalid_shape');
  expect(check('{"mode":"package","source":"reply","format":"pdf"}')).toBe('missing_source');
  expect(check('{"mode":"clarify","question":"Когда?"}')).toBe('accepted');
});

test.each(['txt', 'pdf'])('finalOnly допустим только в плане с файлом %s', (format) => {
  const plan = { title: 'Проверка', stages: ['Расчёт', 'Сверка'] };
  const choice = (extra: object) =>
    parseTaskRoute({
      kind: 'complete',
      text: JSON.stringify({ mode: 'plan', plan: { ...plan, ...extra } }),
      usage: { input: 1, output: 1 },
    });
  expect(choice({ format, finalOnly: true })).toMatchObject({
    mode: 'plan',
    plan: { format, finalOnly: true },
  });
  expect(choice({ format, finalOnly: false })).toMatchObject({
    mode: 'plan',
    plan: { format, finalOnly: false },
  });
  expect(choice({ finalOnly: true })).toBeUndefined();
  expect(choice({ format, finalOnly: 'да' })).toBeUndefined();
  expect(choice({ format, finalOnly: true, unknown: true })).toBeUndefined();
});
