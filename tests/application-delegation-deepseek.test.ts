import { expect, test, vi } from 'vitest';
import type { LlmClient } from '../src/llm/types';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { estimateRequestInput } from '../src/core/context/budget';
import { answer, mention, peer } from './helpers/application-response-fixture';
import { call, calls, task, result, feedback, trial } from './helpers/delegation-fixture';

async function separate() {
  const main = vi.fn<LlmClient['complete']>(async () => answer);
  const helper = vi.fn<LlmClient['complete']>(async () => result('Проверено'));
  const auxiliary = vi.fn<LlmClient['complete']>(async () => answer);
  const summaries = vi.fn<LlmClient['complete']>(async () => answer);
  const app = await trial({
    model: 'deepseek-v4.1-flash',
    modelClients: {
      client: { complete: main },
      delegationClient: { complete: helper },
      auxiliaryClient: { complete: auxiliary },
      recapClient: { complete: summaries },
    },
  });
  return { ...app, main, helper, auxiliary, summaries };
}

test.each([peer, 41])(
  'отдельный клиент на входе %i, сжатие с подтверждённым источником и закрытые диагностические данные',
  async (destination) => {
    const app = await separate();
    try {
      app.main.mockResolvedValueOnce(calls(task('private-id')));
      app.helper
        .mockResolvedValueOnce(calls(call('compact_context', 'early', {})))
        .mockResolvedValueOnce({
          ...answer,
          text: JSON.stringify({
            evidence: [{ ref: 'current', quote: 'зелёный парус' }],
            question: '',
          }),
        })
        .mockResolvedValueOnce(result('Сверено', ['current']));
      const id = app.submit(
        (destination === peer ? mention : '') + ' зелёный парус',
        41,
        undefined,
        destination,
      );
      if (destination === 41)
        await vi.waitFor(() => expect(app.main).toHaveBeenCalled(), { timeout: 5000, interval: 5 });
      const { payload } = await app.trace(id, 12000, destination);
      expect(app.helper).toHaveBeenCalledTimes(3);
      expect(app.helper.mock.calls.map(([r]) => r.maxOutputTokens)).toEqual([10000, 2048, 10000]);
      expect(app.auxiliary).not.toHaveBeenCalled();
      expect(app.summaries).not.toHaveBeenCalled();
      const mainOutput = app.main.mock.calls[0]![0].maxOutputTokens;
      expect(mainOutput).toBeGreaterThan(25000);
      expect(mainOutput).toBeLessThan(50000);
      const described = app.main.mock.calls[0]![0].tools?.find((t) => t.name === 'delegate');
      expect(described?.parameters).toMatchObject({ properties: { output: { maximum: 25000 } } });
      expect(app.sends).toHaveLength(1);
      expect(payload.diagnostics?.delegation).toMatchObject([
        {
          model: 'deepseek-v4.1-flash',
          attempts: 3,
          compactions: 1,
          confirmedOutput: 7,
          unknownOutput: 0,
          fallbackReason: 'uncalibrated',
          durationMs: expect.any(Number),
          state: 'complete',
          confirmed: 22,
          unknown: 0,
        },
      ]);
      expect(JSON.stringify(payload.diagnostics)).not.toMatch(/зелёный|парус|private-id/iu);
    } finally {
      await app.close();
    }
  },
  18000,
);

test('одна из ветвей недоступна, вторая и ответ Пенька остаются работоспособны', async () => {
  const app = await separate();
  try {
    app.main.mockResolvedValueOnce(calls(task('one'), task('two')));
    app.helper
      .mockResolvedValueOnce({ kind: 'error', code: 'network', message: 'Отказ' })
      .mockResolvedValueOnce(result('Данные сверены'));
    const { payload } = await app.trace(app.submit(mention), 12000);
    expect(app.helper).toHaveBeenCalledTimes(2);
    expect(app.auxiliary).not.toHaveBeenCalled();
    expect(payload.diagnostics?.delegation?.map((d) => d.state)).toEqual([
      'unavailable',
      'complete',
    ]);
    expect(feedback(app.main.mock.calls[1]![0])[1]?.answer).toBe('Данные сверены');
    expect(app.sends).toHaveLength(1);
  } finally {
    await app.close();
  }
}, 18000);

test('потеря квитанции и нехватка квоты на продолжение сохраняют резерв для финала', async () => {
  const app = await separate();
  try {
    const budget = tokenBudgetStore(app.storage);
    app.main.mockResolvedValueOnce(calls(task('read', ['history_search'])));
    app.helper.mockImplementationOnce(async () => {
      const balance = budget.read(app.scope, true, app.start).total;
      budget.update(
        app.scope,
        true,
        { total: Number(balance.confirmed + balance.reserved) },
        app.start,
      );
      return {
        ...calls(call('history_search', 's', { query: 'Лев' })),
        usage: { input: null, output: null },
      };
    });
    const { payload } = await app.trace(app.submit(mention), 12000);
    const first = app.helper.mock.calls[0]![0];
    expect(app.helper).toHaveBeenCalledOnce();
    expect(app.sends).toHaveLength(1);
    expect(payload.diagnostics?.delegation).toMatchObject([
      { state: 'limit', unknown: 1, attempts: 1 },
    ]);
    expect(budget.read(app.scope, true, app.start).total.reserved).toBe(
      BigInt(estimateRequestInput(first) + first.maxOutputTokens),
    );
  } finally {
    await app.close();
  }
}, 18000);

test('поручение этапа долгой работы идёт через DeepSeek, этапы завершаются основной моделью', async () => {
  const app = await separate();
  try {
    app.main
      .mockResolvedValueOnce(
        calls(call('start_long_task', 'plan', { title: 'Смета', stages: ['Расчёт', 'Проверка'] })),
      )
      .mockResolvedValueOnce(calls(task('price')))
      .mockResolvedValueOnce({ ...answer, text: 'Стоимость 500 руб.' })
      .mockResolvedValueOnce({ ...answer, text: 'Проверка завершена.' });
    await app.trace(app.submit(mention + ' составь смету в два этапа'), 15000);
    expect(app.helper).toHaveBeenCalledOnce();
    expect(app.helper.mock.calls[0]![0].maxOutputTokens).toBe(10000);
    expect(app.auxiliary).not.toHaveBeenCalled();
    expect(app.sends).toHaveLength(2);
  } finally {
    await app.close();
  }
}, 20000);
