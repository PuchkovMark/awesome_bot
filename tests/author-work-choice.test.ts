import { expect, test } from 'vitest';
import { choiceRequest, parseTaskRoute } from '../src/core/agent-loop/task-choice';
import type { WorkOptions } from '../src/core/agent-loop/author-work-choice';

const current = 'Сотри все мои незаконченные планы';
const work: WorkOptions = { count: 1, paused: true, finishing: false, available: [1, 3] };
const parse = (choice: unknown, options?: WorkOptions) =>
  parseTaskRoute(
    {
      kind: 'complete',
      text: JSON.stringify(choice),
      usage: { input: 1, output: 1 },
    },
    undefined,
    { current, ...(options && { work: options }) },
  );

test('выбор ограничен предоставленными вариантами, распоряжение из цитаты не подтверждает удаление', () => {
  for (const action of ['pause', 'resume', 'finish', 'cancel', 'new', 'uncertain']) {
    const mode = { mode: 'control', action };
    expect(parse(mode)).toBeUndefined();
    expect(parse(mode, work)).toEqual(mode);
    expect(parse({ ...mode, job: 99 }, work)).toBeUndefined();
  }
  const clear = { mode: 'control', action: 'clear', request: current };
  expect(parse(clear, work)).toEqual(clear);
  expect(parse({ ...clear, request: 'Удали' }, work)).toBeUndefined();
  expect(parse({ ...clear, action: 'pause' }, work)).toBeUndefined();
  const deliver = { mode: 'control', action: 'deliver', sections: [3] };
  expect(parse(deliver, work)).toBeUndefined();
  expect(parse(deliver, { ...work, finishing: true })).toEqual(deliver);
  expect(parse({ ...deliver, sections: [2] }, { ...work, finishing: true })).toBeUndefined();
  expect(parse({ ...deliver, sections: [3, 3] }, { ...work, finishing: true })).toBeUndefined();
});
test('инструкция отличает отрицание, разговор и продолжение от новой работы', () => {
  const request = choiceRequest({
    current: 'Он сказал «стой», но ты продолжай.',
    reply: current,
    work,
    sessionId: 'test',
    signal: new AbortController().signal,
  });
  expect(JSON.parse(request.messages[0]!.text!).work).toEqual(work);
  expect(request.system).toContain('отрицани');
  expect(request.system).not.toContain('только командами');
});
