import { expect, test } from 'vitest';
import { answer, mention } from './helpers/application-response-fixture';
import { call, calls, feedback, result, task, trial } from './helpers/delegation-fixture';

test.each([2000, 2500, 9500])(
  'после %i букв доступны поправка и исходная цитата без второго вызова помощника',
  async (length) => {
    const app = await trial();
    try {
      app.main
        .mockResolvedValueOnce(calls(task('time')))
        .mockResolvedValueOnce(
          calls(call('read_delegation', 'check', { details: 'delegate:time', source: 'current' })),
        )
        .mockImplementationOnce(async (r) => ({
          ...answer,
          text: JSON.stringify(feedback(r).at(-1)).includes('19:45')
            ? 'Встреча в 19:45.'
            : 'Нет данных.',
        }));
      app.helper.mockResolvedValueOnce(
        result('я'.repeat(length) + ' Встреча в 19:45.', ['current'], {
          corrections: ['19:45'],
          evidence: [{ ref: 'current', quote: '19:45' }],
        }),
      );
      const trace = await app.trace(app.submit(mention + ' Время поменяли на 19:45.'), 5000);
      const second = app.main.mock.calls[1]![0];
      expect(second.tools?.map((t) => t.name)).toContain('read_delegation');
      expect(feedback(second)[0]).toMatchObject({
        details: 'delegate:time',
        answer: expect.stringContaining('19:45'),
        status: length > 3000 ? 'incomplete' : 'complete',
      });
      expect(app.sends.map((s) => s.text)).toEqual(['Встреча в 19:45.']);
      expect(app.helper).toHaveBeenCalledOnce();
      expect(trace.payload.diagnostics?.delegation?.[0]).toMatchObject({
        consulted: true,
        citations: 1,
      });
    } finally {
      await app.close();
    }
  },
);

test('явная передача одной ветви даёт другой вывод и его оригинал без промежуточных шагов', async () => {
  const app = await trial();
  try {
    app.main
      .mockResolvedValueOnce(calls(task('one')))
      .mockResolvedValueOnce(calls(task('two', [], ['delegate:one'])));
    app.helper
      .mockResolvedValueOnce(result('Проверенный факт'))
      .mockResolvedValueOnce(
        calls(call('read_source', 'source', { ref: 'delegate:one/current', start: 0 })),
      )
      .mockResolvedValueOnce(result('Сверено', ['delegate:one/current']));
    const trace = await app.trace(app.submit(mention + ' Исходные данные.'), 5000);
    expect(JSON.stringify(app.helper.mock.calls[2]?.[0].messages)).toContain('Исходные данные');
    expect(JSON.stringify(app.main.mock.calls.at(-1)?.[0].messages)).not.toContain('read_source');
    expect(feedback(app.main.mock.calls.at(-1)![0])[1]).toMatchObject({
      status: 'complete',
      answer: 'Сверено',
    });
    expect(trace.payload.diagnostics?.delegation?.[0]?.consulted).toBe(true);
  } finally {
    await app.close();
  }
});
