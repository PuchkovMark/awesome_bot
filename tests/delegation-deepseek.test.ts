import { expect, test, vi } from 'vitest';
import { serviceWindow } from '../src/app/auxiliary-input-meter';
import {
  delegationContext,
  helperMeasurement,
  type HelperWindow,
} from '../src/core/agent-loop/delegation-context';
import { delegateFeedback, delegationDetails } from '../src/core/agent-loop/delegation-result';
import { estimateRequestInput } from '../src/core/context/budget';
import { call, calls, helperFixture, result, task } from './helpers/delegation-fixture';

// Синтетический предел для проверки границ, без обращения к модели.
const bounded = {
  ...serviceWindow(1000000),
  window: 1048576,
  maxInput: 983040,
  maxOutput: 65536,
  fallback: { window: 1048576, maxOutput: 65536 },
};
const measured = (input: number): HelperWindow => ({
  ...bounded,
  measure: () => ({ input, method: 'local' }),
});
const input = { sessionId: 'test', maxOutputTokens: 65_536 };
const current = { ref: 'current', text: 'Вход 450 руб.', messageIds: [1] };
const statusNames = ['context_status', 'compact_context', 'read_source', 'select_sources'];

test('два независимых полных окна и собственные четыре операции при пустом списке чтений', async () => {
  const f = helperFixture({ profile: measured(983_040), unlimited: true });
  const done = await Promise.all(['a', 'b'].map((id) => f.execute(task(id))));
  expect(done.map((d) => d.status)).toEqual(['complete', 'complete']);
  expect(f.attempt).toHaveBeenCalledTimes(2);
  for (const [r] of f.attempt.mock.calls) {
    expect(r.maxOutputTokens).toBe(65_536);
    expect(estimateRequestInput(r)).toBe(983_040);
    expect(r.tools?.map((t) => t.name)).toEqual(statusNames);
  }
});

test.each([
  [983041, 65535],
  [400, 65537],
])('граница %i + %i не допускается', async (size, output) => {
  const f = helperFixture({ profile: measured(size) });
  const response = await f.execute(
    call('delegate', 'x', { goal: 'проверить', tools: [], sources: [], output }),
  );
  expect(response.status).toBe('limit');
  expect(f.attempt).not.toHaveBeenCalled();
});

test.each([983040, 20000])('три порога при доступном входе %i', async (maxInput) => {
  for (const [share, before, after] of [
    [70, 'normal', 'select'],
    [85, 'select', 'summarize'],
    [95, 'summarize', 'rebuild'],
  ] as const) {
    for (const offset of [-1, 0, 1]) {
      const n = (maxInput * share) / 100 + offset;
      const ctx = delegationContext(input, 'цель', measured(n), true, () =>
        maxInput === 983040 ? 2_500_000 : maxInput + input.maxOutputTokens,
      );
      const r = ctx.initial([current], [])!;
      expect(ctx.measure(r)).toMatchObject({ fits: true, limit: maxInput });
      expect(ctx.level(r)).toBe(offset < 0 ? before : after);
      const status = JSON.parse(ctx.internal(call('context_status', 'status', {}), r)!);
      expect(status).toMatchObject({
        input: n,
        remaining: maxInput - n,
        outputReserve: 65536,
        constrainedBy: maxInput === 983040 ? 'model' : 'quota',
      });
      const summary = vi.fn(async () => undefined);
      await ctx.reduce(r, r.tools!, summary);
      await ctx.reduce(r, r.tools!, summary);
      expect(summary).toHaveBeenCalledTimes(n * 100 >= maxInput * 85 ? 1 : 0);
    }
  }
});

test('при полном окне старый предел не запускает сжатие, малый резерв ответа не расширяет предел входа', async () => {
  const ctx = delegationContext(input, 'цель', measured(64000));
  const r = ctx.initial([current], [])!;
  const summarize = vi.fn(async () => undefined);
  expect(await ctx.reduce(r, r.tools!, summarize)).toBe(r);
  expect(summarize).not.toHaveBeenCalled();
  expect(helperMeasurement({ ...r, maxOutputTokens: 1 }, measured(983041)).fits).toBe(false);
  expect(helperMeasurement(r, { ...measured(64000), maxInput: 63999 }).fits).toBe(false);
});

test('общая квота при продолжении может уменьшить резерв, но не изменить предел модели', async () => {
  let remaining = 100_000;
  const f = helperFixture({
    profile: measured(6000),
    remainingTokens: () => remaining,
    unlimited: true,
  });
  f.attempt.mockImplementationOnce(async () => {
    remaining = 7300;
    return calls(call('context_status', 'st', {}));
  });
  expect((await f.execute(task('quota'))).status).toBe('complete');
  expect(f.attempt.mock.calls.map(([r]) => r.maxOutputTokens)).toEqual([65536, 1300]);
  expect(estimateRequestInput(f.attempt.mock.calls[1]![0])).toBe(6000);
});

test('операции требуют выданного источника, повтор сжатия без добавления не запускает модель', async () => {
  const ctx = delegationContext(input, 'цель', bounded, true);
  const r = ctx.initial([current], [])!;
  const compact = call('compact_context', 's', {});
  const summary = vi.fn(async () =>
    JSON.stringify({ question: 'цена', evidence: [{ ref: 'current', quote: '450 руб' }] }),
  );
  expect(ctx.internal(call('context_status', 'f', { chat: 'чужой' }), r)).toBeUndefined();
  expect(ctx.internal(call('compact_context', 'f', { sources: ['history1'] }), r)).toBeUndefined();
  expect(ctx.internal(call('read_source', 'f', { ref: 'history1', start: 0 }), r)).toBeUndefined();
  expect(ctx.internal(compact)).toContain('true');
  const once = await ctx.reduce(r, r.tools!, summary);
  expect(ctx.internal(compact)).toContain('false');
  await ctx.reduce(once, once.tools!, summary);
  expect(ctx.remember({ ...current, ref: 'copy' })).toBe(true);
  ctx.internal(call('compact_context', 'copy', {}));
  await ctx.reduce(once, once.tools!, summary);
  expect(summary).toHaveBeenCalledOnce();
});

test('после сжатия можно повторно проверить остаток места без нового чтения', async () => {
  const f = helperFixture({ profile: bounded, unlimited: true, resolve: () => current });
  f.attempt
    .mockResolvedValueOnce(calls(call('context_status', 'before', {})))
    .mockResolvedValueOnce(calls(call('compact_context', 'now', {})))
    .mockResolvedValueOnce({
      kind: 'complete',
      usage: { input: 20, output: 5 },
      text: JSON.stringify({ question: '', evidence: [{ ref: 'current', quote: '450 руб' }] }),
    })
    .mockResolvedValueOnce(calls(call('context_status', 'after', {})));
  expect((await f.execute(task('refresh'))).status).toBe('complete');
  const last = f.attempt.mock.calls.at(-1)![0].messages.at(-1);
  expect(last).toMatchObject({ role: 'tool', callId: 'after' });
  expect(last?.text).toContain('outputReserve');
  expect(f.tool).not.toHaveBeenCalled();
});

test('отзыв выданного чтения во время сжатия блокирует показ отрывков', async () => {
  let valid = true;
  const f = helperFixture({
    profile: bounded,
    unlimited: true,
    allowedTools: () =>
      valid
        ? [
            {
              name: 'history_read',
              access: 'read',
              description: 'чтение',
              parameters: { type: 'object' },
            },
          ]
        : [],
  });
  f.attempt
    .mockResolvedValueOnce(calls(call('compact_context', 'early', {})))
    .mockImplementationOnce(async () => {
      valid = false;
      return {
        ...result(''),
        text: JSON.stringify({ question: '', evidence: [{ ref: 'current', quote: 'жж' }] }),
      } as const;
    });
  const output = await f.execute(task('revoked', ['history_read']));
  expect(output).toMatchObject({ status: 'cancelled', answer: '', citations: [] });
  expect(output.originals).toBeUndefined();
  expect(f.attempt).toHaveBeenCalledTimes(2);
});

test('на остановке Пеньку возвращаются только сверенные цитаты и причина', async () => {
  const f = helperFixture({ profile: bounded, unlimited: true, resolve: () => current });
  f.attempt
    .mockResolvedValueOnce(
      calls(
        call('select_sources', 'select', {
          question: 'проверить',
          evidence: [{ ref: 'current', quote: '450 руб' }],
        }),
      ),
    )
    .mockResolvedValueOnce(undefined);
  const response = await f.execute(task('partial'));
  expect(response).toMatchObject({
    status: 'limit',
    citations: ['current'],
    evidence: [{ ref: 'current', quote: '450 руб' }],
  });
  expect(response.gaps.length).toBeGreaterThan(0);
  const message = JSON.parse(delegateFeedback('partial', response).text);
  const details = delegationDetails(() => true);
  details.save('partial', response);
  expect(details.read(message.details, 'current')?.text).toContain(current.text);
});

test.each([true, false])(
  'при сбое выдача выбранных оснований требует действующего доступа (%s)',
  async (valid) => {
    let allowed = true;
    const f = helperFixture({
      profile: bounded,
      unlimited: true,
      resolve: () => current,
      verify: async () => allowed,
    });
    f.attempt
      .mockResolvedValueOnce(
        calls(
          call('select_sources', 'select', {
            question: 'Проверить цену',
            evidence: [{ ref: 'current', quote: '450 руб' }],
          }),
        ),
      )
      .mockImplementationOnce(async () => {
        allowed = valid;
        return { kind: 'error', code: 'network', message: 'test' };
      });
    const response = await f.execute(task('network'));
    expect(response.status).toBe(valid ? 'incomplete' : 'cancelled');
    expect(response.citations).toEqual(valid ? ['current'] : []);
    expect(!!response.originals).toBe(valid);
  },
);

test('разовое чтение сверх окна сохраняет исправление, ссылку и доступ к оригиналу без нового чтения', async () => {
  const text = 'Вход 400 руб. ' + 'Данные. '.repeat(6300) + ' Поправка. Стоимость 500 руб.';
  const f = helperFixture({ profile: { ...bounded, maxInput: 16000 }, unlimited: true });
  f.tool.mockResolvedValue({ ref: 'read:file', messageIds: [7], text });
  f.attempt
    .mockResolvedValueOnce(calls(call('read_document', 'file', {})))
    .mockResolvedValueOnce(
      calls(call('read_source', 'tail', { ref: 'read:file', start: text.length - 40 })),
    )
    .mockResolvedValueOnce(result('Проверена поправка 500 руб.', ['read:file']));
  const response = await f.execute(task('read', ['read_document'], []));
  expect(response.status).toBe('incomplete');
  expect(response.originals?.get('read:file')?.text).toBe(text);
  expect(f.tool).toHaveBeenCalledOnce();
  expect(f.attempt).toHaveBeenCalledTimes(3);
  for (const [r] of f.attempt.mock.calls.slice(1)) {
    expect(estimateRequestInput(r)).toBeLessThanOrEqual(16000);
    expect(JSON.stringify(r.messages)).toContain('500 руб.');
  }
});

test('число вызовов за порцию сохраняется, общих ограничений по числу порций нет', async () => {
  for (const n of [32, 33]) {
    const f = helperFixture({ profile: bounded, unlimited: true });
    f.tool.mockImplementation(async (call) => ({
      ref: 'read:' + call.id,
      text: 'доступно',
      messageIds: [7],
    }));
    for (let batch = 0; batch < 3; batch++)
      f.attempt.mockResolvedValueOnce(
        calls(
          ...Array.from({ length: n }, (_, index) =>
            call('history_search', String(n * batch + index), { query: n * batch + index }),
          ),
        ),
      );
    const response = await f.execute(task('count', ['history_search']));
    expect(f.tool).toHaveBeenCalledTimes(n === 32 ? 96 : 0);
    expect(response.status).toBe(n === 32 ? 'complete' : 'incomplete');
  }
});

test('сбой ответа допускает завершение по тем же фактам без повторного чтения', async () => {
  const f = helperFixture({ profile: bounded, unlimited: true });
  f.tool.mockResolvedValue({ ref: 'read:r', text: 'Марк, 19:45', messageIds: [7] });
  f.attempt
    .mockResolvedValueOnce(calls(call('history_search', 'r', { query: 'Марк' })))
    .mockResolvedValueOnce({
      kind: 'incomplete',
      text: '{"answer":"повреждён',
      usage: { input: 100, output: 65536 },
    })
    .mockResolvedValueOnce(result('Марк, 19:45', ['read:r']));
  expect((await f.execute(task('rescue', ['history_search']))).status).toBe('complete');
  const last = f.attempt.mock.calls.at(-1)![0];
  expect(last.tools).toBeUndefined();
  expect(last.messages).toEqual(f.attempt.mock.calls[1]![0].messages);
  expect(JSON.stringify(last)).not.toContain('повреждён');
  expect(f.tool).toHaveBeenCalledOnce();
});

test('две остановки генерации подряд завершают поручение, без попыток по кругу', async () => {
  const f = helperFixture({ profile: bounded, unlimited: true });
  f.attempt.mockResolvedValue({
    kind: 'empty',
    finishReason: 'length',
    usage: { input: 100, output: 65536 },
  });
  const response = await f.execute(task('empty'));
  expect(response.status).toBe('incomplete');
  expect(f.attempt).toHaveBeenCalledTimes(2);
});

test('только явно переданные основания первого вывода доступны второй ветви', async () => {
  const f = helperFixture({
    profile: bounded,
    unlimited: true,
    resolve: (ref) => ({
      ref,
      text: ref === 'current' ? 'Проверенный факт' : 'Опущенный черновик',
      messageIds: [7],
    }),
  });
  f.attempt
    .mockResolvedValueOnce(result('Проверено', ['current']))
    .mockResolvedValueOnce(
      calls(call('read_source', 'proof', { ref: 'delegate:first/current', start: 0 })),
    )
    .mockResolvedValueOnce(result('Повторно проверено', ['delegate:first/current']));
  await f.execute(task('first', [], ['current', 'history1']));
  const out = await f.execute(task('second', [], ['delegate:first']));
  expect(out.status).toBe('complete');
  expect(JSON.stringify(f.attempt.mock.calls.at(-1)![0].messages)).toContain('Проверенный факт');
  expect(JSON.stringify(f.attempt.mock.calls.slice(1))).not.toContain('Опущенный черновик');
});

test('оригиналы помощника не могут превысить 8 МиБ при большом окне', () => {
  const ctx = delegationContext(input, 'цель', bounded, true);
  const overhead = Buffer.byteLength(JSON.stringify(['a', [1]]));
  expect(ctx.remember({ ref: 'a', text: 'x'.repeat(8388608 - overhead), messageIds: [1] })).toBe(
    true,
  );
  expect(ctx.retainedBytes()).toBe(8388608);
  expect(ctx.remember({ ref: 'b', text: '', messageIds: [] })).toBe(false);
});

test('после отзыва прежняя успешная попытка не выдаёт участнику исходник повторно', async () => {
  let visible = true;
  const f = helperFixture({ profile: bounded, visible: () => visible, unlimited: true });
  const first = task('proof');
  expect((await f.execute(first)).status).toBe('complete');
  visible = false;
  const denied = await f.execute(first);
  expect(denied).toMatchObject({ status: 'cancelled', answer: '', citations: [] });
  expect(denied.originals).toBeUndefined();
  expect(f.attempt).toHaveBeenCalledOnce();
});

test('дочитывание длинной строки учитывает эмодзи и не разрывает пару суррогатов', () => {
  const ctx = delegationContext(input, 'цель', bounded, true);
  const text = 'б'.repeat(4095) + '🏄🌲текст';
  ctx.initial([{ ...current, text }], []);
  const page = (start: number) =>
    JSON.parse(ctx.internal(call('read_source', 'x', { ref: 'current', start }))!);
  expect(page(0)).toEqual({ ref: 'current', text: 'б'.repeat(4095) + '🏄', next: 4096 });
  expect(page(4096)).toEqual({ ref: 'current', text: '🌲текст' });
});

test('при 95% пересборка сохраняет позднюю поправку и доступность статуса', async () => {
  const ctx = delegationContext(input, 'Сверь', bounded, true);
  const text = 'я'.repeat(475_000) + ' Поправка на 19:45.';
  const request = ctx.initial([{ ...current, text }], [])!;
  expect(ctx.level(request)).toBe('rebuild');
  const status = call('context_status', 's', {});
  const note = vi.fn(async () => undefined);
  const reduced = await ctx.reduce(
    {
      ...request,
      messages: [
        ...request.messages,
        { role: 'assistant', toolCalls: [status] },
        { role: 'tool', callId: 's', text: ctx.internal(status, request)! },
      ],
    },
    request.tools!,
    note,
  );
  expect(ctx.level(reduced)).toBe('normal');
  expect(note).not.toHaveBeenCalled();
  const shown = JSON.stringify(reduced.messages);
  expect(shown).toContain('19:45');
  expect(shown).toContain('outputReserve');
  expect(shown).toContain('uncalibrated');
});
