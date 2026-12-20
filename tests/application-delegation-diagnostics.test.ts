import { expect, test } from 'vitest';
import { encodeTrace } from '../src/storage/trace-validation';
import { operationList } from '../src/contracts/reply-diagnostics';
import { mention, until } from './helpers/application-response-fixture';
import { call, calls, result, task, trial } from './helpers/delegation-fixture';
test.each(['code', 'standard'] as const)(
  '%s — предложение схемы без навязывания вызова',
  async (toolMode) => {
    const app = await trial({ toolMode });
    try {
      const trace = await app.trace(app.submit(mention + ' Привет!'));
      const d = trace.payload.diagnostics!;
      expect(operationList(d.attempts[0]!.issued)).toContain('delegate');
      expect(d.delegation).toBeUndefined();
      expect(app.main).toHaveBeenCalledOnce();
      expect(app.helper).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
);
test('отказ по правам, фактическая попытка, пустой ответ и запрет данных в диагностике', async () => {
  const app = await trial();
  try {
    app.main.mockResolvedValueOnce(
      calls(task('первый', ['run_code']), task('второй', [], ['current'], 'скрытая цель')),
    );
    app.helper.mockResolvedValueOnce(result(''));
    const trace = await app.trace(app.submit(mention + ' скрытый вопрос'));
    expect(trace.payload.diagnostics?.delegation).toMatchObject([
      { state: 'denied', attempts: 0 },
      {
        state: 'incomplete',
        incompleteReason: 'invalid_format',
        attempts: 1,
        method: 'bytes',
        confirmed: 1,
      },
    ]);
    expect(JSON.stringify(trace.payload.diagnostics)).not.toMatch(/скрыт|первый|второй/u);
    const incomplete = trace.payload.diagnostics!.delegation![1]!;
    const encode = (extra: object) =>
      encodeTrace(
        {
          ...trace.payload,
          diagnostics: { ...trace.payload.diagnostics, delegation: [{ ...incomplete, ...extra }] },
        },
        65536,
      );
    expect(() => encode({})).not.toThrow();
    expect(() => encode({ incompleteReason: 'секретная строка' })).toThrow();
    expect(() => encode({ state: 'complete' })).toThrow();
    const legacy = { ...incomplete };
    Reflect.deleteProperty(legacy, 'incompleteReason');
    expect(() =>
      encodeTrace(
        { ...trace.payload, diagnostics: { ...trace.payload.diagnostics, delegation: [legacy] } },
        65536,
      ),
    ).not.toThrow();
    expect(app.helper).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
});
test('в прямом режиме невыданный вызов закрыт, история по-прежнему доступна', async () => {
  const app = await trial({ toolMode: 'standard', delegation: 'direct' });
  try {
    app.main.mockResolvedValueOnce(
      calls(call('delegate', 'a', { goal: 'факт', sources: [], tools: [] })),
    );
    const trace = await app.trace(app.submit(mention));
    const names = operationList(trace.payload.diagnostics!.attempts[0]!.issued);
    expect(names).not.toContain('delegate');
    expect(names).toContain('history_search');
    expect(app.helper).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});
test('в личке фиксируются только предложение помощника и его запуск, без других инструментов и содержания', async () => {
  const app = await trial();
  try {
    app.main.mockResolvedValueOnce(calls(task('вызов', [], ['current'], 'секретная цель')));
    app.helper.mockResolvedValueOnce(result('Скрытый ответ', ['current']));
    const id = app.submit('Скрытый вопрос', 41, undefined, 41);
    await until(() => expect(app.helper).toHaveBeenCalledOnce());
    const trace = await app.trace(id, 10000, 41);
    const info = trace.payload.diagnostics!;
    expect(info.delegation).toMatchObject([{ attempts: 1, confirmed: 1 }]);
    expect(info.attempts.some((a) => operationList(a.issued).includes('delegate'))).toBe(true);
    for (const a of info.attempts) {
      expect(a.memory).toBeUndefined();
      expect(a.retained).toBeNull();
      expect(
        operationList(
          a.issued | a.available | a.opened | (a.restricted ?? 0) | (a.noRoom ?? 0),
        ).every((n) => n === 'delegate'),
      ).toBe(true);
    }
    expect(info.calls.map((c) => c.name)).toEqual(['delegate']);
    expect(JSON.stringify(info)).not.toMatch(/скрыт|секретная|вызов/iu);
  } finally {
    await app.close();
  }
}, 15000);
