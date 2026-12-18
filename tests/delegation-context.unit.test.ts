import { expect, test, vi } from 'vitest';
import { delegationContext, type HelperWindow } from '../src/core/agent-loop/delegation-context';
import { compactionLevel } from '../src/core/context/compact-working-set';
import { auxiliaryInputMeter } from '../src/app/auxiliary-input-meter';
import { call, calls, haiku, helperFixture, result, task } from './helpers/delegation-fixture';
import type { LlmRequest } from '../src/llm/types';

const input = { sessionId: 'synthetic', maxOutputTokens: 8192 };
const source = (ref: string, text: string) => ({ ref, text, messageIds: [42] });
const create = (profile?: HelperWindow) =>
  delegationContext(input, 'Проверить изменения.', profile ?? auxiliaryInputMeter(haiku));
test.each([16_000, 32_000])(
  'четыре чтения по %i знаков на ветвь, разные цены и повтор двух отдельных оснований',
  async (length) => {
    const contexts = [create(), create()];
    const samples = [0, 1].map((i) => [
      'Июль. Цена 13 руб.',
      'Июль. Цена 14 руб.',
      'Июль. Цена 14 руб.',
      'Исправление. ' + (i ? '18:58' : '19:45') + '.',
    ]);
    const peak: number[] = [];
    for (const [i, context] of contexts.entries()) {
      const prices = samples[i]!;
      const pages = prices.map((fact, index) =>
        source(
          'read:p' + index,
          'А'.repeat(length / 2) + fact + 'Б'.repeat(length / 2 - fact.length),
        ),
      );
      const summarize = vi.fn(async () => undefined);
      let request = context.initial([], [])!;
      for (const page of pages) {
        expect(context.remember(page)).toBe(true);
        const reply = {
          role: 'tool' as const,
          callId: page.ref.slice(5),
          text: JSON.stringify({ ref: page.ref, text: page.text }),
        };
        const next: LlmRequest = {
          ...request,
          messages: [
            ...request.messages,
            { role: 'assistant', toolCalls: [call('read_document', reply.callId, {})] },
            reply,
          ],
        };
        request = await context.reduce(next, [], summarize);
        const measured = context.measure(request);
        expect(measured.fits).toBe(true);
        expect(measured.input).toBeLessThanOrEqual(64000);
        if (page === pages.at(-1) && context.missing.has(page.ref)) {
          const chunk = context.internal(
            call('read_source', 'excerpt', { ref: page.ref, start: length / 2 }),
          );
          expect(chunk).toContain(prices.at(-1));
        }
      }
      const original = (ref: string, start = 0) =>
        context.internal(call('read_source', 'read', { ref, start }));
      expect(original('read:p1', length / 2)).toBe(
        original('read:p2', length / 2)?.replace('read:p2', 'read:p1'),
      );
      for (const [index, fact] of prices.entries())
        expect(original('read:p' + index, length / 2)).toContain(fact);
      expect(JSON.stringify(request.messages)).not.toContain(i ? '19:45' : '18:58');
      peak.push(context.retainedBytes());
    }
    expect(peak.reduce((a, b) => a + b)).toBeLessThanOrEqual(2 * 8_388_608);
  },
);
test('неполный исходник открывается по порядку, перескочить через пропуск нельзя', () => {
  const ctx = create();
  const page = source('document', 'Я'.repeat(40_000));
  const initial = ctx.initial([page], [])!;
  expect(JSON.stringify(initial.messages)).toContain('Пропуск');
  const read = (start: number) =>
    ctx.internal(call('read_source', 'x', { ref: 'document', start }));
  read(39000);
  expect(ctx.missing.size).toBe(1);
  let cursor: number | undefined = 0;
  while (cursor !== undefined) cursor = JSON.parse(read(cursor)!).next;
  expect(ctx.missing.size).toBe(0);
  expect(ctx.remember(source('overflow', 'Я'.repeat(4_194_304)))).toBe(false);
});
test.each([
  [44799, 'normal'],
  [44800, 'select'],
  [54399, 'select'],
  [54400, 'summarize'],
  [60799, 'summarize'],
  [60800, 'rebuild'],
] as const)('при %i следующая порция даёт %s', async (size, expected) => {
  expect(compactionLevel(size, 64_000)).toBe(expected);
  const ctx = create({
    window: 72_192,
    maxOutput: 8192,
    fallback: { window: 72_192, maxOutput: 8192 },
    measure: () => ({ input: size, method: 'local' }),
  });
  const input = ctx.initial([source('a', 'Цена 30 рублей.')], [])!;
  const summarize = vi.fn(
    async () => '{"evidence":[{"ref":"a","quote":"Цена 50 рублей."}],"question":""}',
  );
  expect(await ctx.reduce(input, [], summarize)).toBe(input);
  expect(await ctx.reduce(input, [], summarize)).toBe(input);
  expect(summarize).toHaveBeenCalledTimes(size >= 54_400 ? 1 : 0);
});
test('в середине источника остаются поправка, две цены, два основания и выбор модели', async () => {
  const ctx = create();
  const text =
    'а'.repeat(6200) +
    ' Автор Лев. Поправка на 19:45, цена 300 руб. Льгота не подтверждена. ' +
    'б'.repeat(6200);
  const req = ctx.initial(
    [source('a', text), source('b', text), source('c', 'Цена 500 руб.')],
    [],
  )!;
  const select = call('select_sources', 'choice', {
    evidence: [{ ref: 'a', quote: 'Льгота не подтверждена.' }],
    question: 'Уточнить скидку.',
  });
  expect(ctx.internal(select)).toBeTruthy();
  expect(ctx.internal(select)).toBeUndefined();
  const out = await ctx.reduce(req, [], async () => undefined);
  const shown = JSON.stringify(out.messages);
  for (const phrase of [
    '19:45',
    '300 руб',
    '500 руб',
    'Льгота',
    'Совпадает с a',
    'Уточнить скидку',
  ])
    expect(shown).toContain(phrase);
  expect(ctx.measure(out).input).toBeLessThan(ctx.measure(req).input);
});
test('утрата доступа после чтения прерывает ветвь до следующей попытки', async () => {
  let valid = true;
  const f = helperFixture({ visible: () => valid });
  f.attempt
    .mockResolvedValueOnce(calls(call('history_search', 'x', { query: 'поправка' })))
    .mockResolvedValueOnce(result('Не показывать', ['read:x']));
  f.tool.mockImplementationOnce(async () => {
    valid = false;
    return source('read:x', 'закрытая запись');
  });
  expect((await f.execute(task('check', ['history_search']))).status).toBe('cancelled');
  expect(f.attempt).toHaveBeenCalledOnce();
});

test('плотная таблица не вытесняет позднюю поправку за пределами первых 32 цен', async () => {
  const ctx = create();
  const prices = Array.from(
    { length: 68 },
    (_, i) => 'Позиция ' + i + ' за 400 рублей. ' + 'Описание. '.repeat(20),
  ).join('\n');
  const req = ctx.initial(
    [source('prices', prices + '\nИсправление для группы. Вход свободный.\n' + 'я'.repeat(8000))],
    [],
  )!;
  expect(
    ctx.internal(
      call('select_sources', 'pick', {
        evidence: [{ ref: 'prices', quote: 'Позиция 42 за 400 рублей.' }],
        question: 'Проверить доступ.',
      }),
    ),
  ).toBeTruthy();
  const reduced = await ctx.reduce(req, [], async () => undefined);
  expect(JSON.stringify(reduced.messages)).toContain('Вход свободный.');
  expect(ctx.measure(reduced).input).toBeLessThan(ctx.measure(req).input);
});
