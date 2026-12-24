import { expect, test, vi } from 'vitest';
import { runDeepStage } from '../src/app/deep-agents';

const first = {
  state: 'active' as const,
  completed: 0,
  sections: [],
  clarification: null,
  plan: { title: 'Встреча', stages: ['План', 'Итог'] },
};

test('изолированные исполнители получают роль из сохранённого этапа. Пауза не вызывает модель', async () => {
  const signal = new AbortController().signal;
  const complete = { kind: 'complete', text: 'Закрытый ответ' };
  const execute = vi.fn(async (_instruction: string) => complete);
  const run = (task: Parameters<typeof runDeepStage>[0]) =>
    runDeepStage(task, signal, () => true, execute);
  expect(await run(first)).toBe(complete);
  expect(await run({ ...first, state: 'input' })).toBeUndefined();
  expect(await run({ ...first, state: 'quota' })).toBeUndefined();
  expect(execute).toHaveBeenCalledTimes(1);
  const last = { ...first, sections: ['Закрытый раздел'], completed: 1 };
  expect(await run(last)).toBe(complete);
  expect(await run({ ...last, clarification: 'Закрытое уточнение' })).toBe(complete);
  expect(await run({ ...last, sections: ['', 'Финал'], previousSection: 'Закрытая правка' })).toBe(
    complete,
  );
  expect(execute).toHaveBeenCalledTimes(4);
  const instructions = execute.mock.calls.map(([instruction]) => instruction);
  expect(instructions[0]).toContain('ask_task_author');
  expect(instructions[1]).toContain('Сверь итог');
  expect(instructions[2]).toContain('Сверь итог');
  expect(instructions[2]).toContain('Примени уточнение');
  expect(instructions[3]).not.toContain('Сверь итог');
  expect(instructions.join(' ')).not.toMatch(/Закрыт/);
});

test('отмена и отзыв исключают поздний результат. Ошибка не порождает повторного запуска', async () => {
  const ctl = new AbortController();
  let active = true;
  const execute = vi.fn(async () => {
    active = false;
    return { kind: 'complete' };
  });
  const run = () => runDeepStage(first, ctl.signal, () => active, execute);
  expect(await run()).toBeUndefined();
  expect(await run()).toBeUndefined();
  expect(execute).toHaveBeenCalledTimes(1);
  active = true;
  execute.mockRejectedValueOnce(new Error('model_failed'));
  await expect(run()).rejects.toThrow('model_failed');
  ctl.abort();
  expect(await run()).toBeUndefined();
  expect(execute).toHaveBeenCalledTimes(2);
});
