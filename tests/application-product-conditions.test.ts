import { checkProductConditions } from '../src/app/product-conditions';

import { expect, test, vi } from 'vitest';
import { conditionInstruction } from '../src/core/agent-loop/product-conditions';
import type { LlmRequest, LlmResult } from '../src/llm/types';
import { webSearch } from '../src/web-search/search';
import type { MarketQuery } from '../src/web-search/marketplaces/types';
import { answer, fixture, peer, mention } from './helpers/application-response-fixture';
import { searchTurn } from './helpers/search-turn';
import { card, row } from './fixtures/direct-markets';

test.each([
  [peer, 'product_search', 'везде кроме Ozon', ['wildberries', 'yandex_market', 'avito']],
  [
    41,
    'web_search',
    'на Ozon уже смотрел, проверь остальные',
    ['wildberries', 'yandex_market', 'avito'],
  ],
  [peer, 'product_compare', 'сравни WB и Маркет', ['wildberries', 'yandex_market']],
] as const)(
  'изолированная сверка %i %s для «%s» до запроса к поставщику',
  async (destination, name, question, markets) => {
    const recipients: string[] = [];
    const seen: LlmRequest[] = [];
    const read = vi.fn(async (url: string) => card(url));
    const app = await fixture({
      taskChoiceClient: {
        complete: async (req) => {
          if (req.system !== conditionInstruction) return { ...answer, text: '{"mode":"direct"}' };
          seen.push(req);
          expect(recipients).toEqual([]);
          return {
            ...answer,
            text: JSON.stringify({ mode: 'new', markets, used: 'new', position: null }),
            usage: { input: 417, output: 32 },
          };
        },
      },
      webSearch: webSearch({
        market: async (q: MarketQuery) => {
          recipients.push(q.marketplace);
          return q.marketplace === 'wildberries' ? [row('wildberries', '43651')] : [];
        },
        read,
      }),
    });
    try {
      const id = app.submit(
        (destination === peer ? mention + ' ' : '') + 'Привет',
        41,
        undefined,
        destination,
      );
      if (destination === 41)
        await vi.waitFor(() => expect(app.sends.length).toBeGreaterThan(0), { timeout: 6000 });
      await app.trace(id, 12000, destination);
      expect(seen).toEqual([]);
      app.at(2000);
      const turn = await searchTurn(
        app,
        'Galaxy A56, ' + question + ' «б/у, подойдёт Ozon»',
        name,
        {
          query: 'Galaxy A56',
          ...(name === 'web_search' ? { kind: 'product' } : { allowUsed: true }),
        },
        (data) =>
          data?.results?.[0] ? 'Вот он [[material:' + data.results[0].ref + ']]' : 'Нет варианта',
        destination,
      );
      expect(seen).toHaveLength(1);
      expect(seen[0]?.tools).toBeUndefined();
      expect(seen[0]?.messages).toHaveLength(1);
      expect(JSON.stringify(seen[0]?.messages)).not.toMatch(/подойдёт|б\/у|Привет/);
      expect(recipients).toEqual(markets);
      expect(read).toHaveBeenCalledOnce();
      expect(turn.sent.text).toContain('wildberries.ru');
      expect(
        app.db
          .prepare(
            'SELECT count(*) FROM token_budget_attempts WHERE input_tokens=417 AND output_tokens=32',
          )
          .pluck()
          .get(),
      ).toBe(1);
      expect(app.db.prepare('SELECT count(*) FROM product_conditions').pluck().get()).toBe(0);
    } finally {
      await app.close();
    }
  },
  60000,
);

test('противоречивые условия Ozon дают модели повод уточнить просьбу без обращения к витрине', async () => {
  const market = vi.fn(async () => []);
  const read = vi.fn(async (url: string) => card(url));
  const check = vi.fn(async (request: LlmRequest) => ({
    ...answer,
    text: request.system === conditionInstruction ? '{"mode":"clarify"}' : '{"mode":"direct"}',
  }));
  const app = await fixture({
    taskChoiceClient: { complete: check },
    webSearch: webSearch({ market, read }),
  });
  try {
    const question = 'Ищи этот телефон только на Ozon, но на Ozon ничего не отправляй.';
    const clarification = 'Разрешишь обратиться к Ozon или оставить только уже известные сведения?';
    const turn = await searchTurn(
      app,
      question,
      'product_search',
      { query: 'Galaxy A56' },
      (result) => (result?.status === 'clarify' ? clarification : 'Неожиданный ответ'),
    );
    const requests = check.mock.calls.filter(
      ([request]) => request.system === conditionInstruction,
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]![0].messages[0]!.text).toContain(question);
    expect(market).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(turn.sent.text).toBe(clarification);
  } finally {
    await app.close();
  }
}, 30000);

function gate(send: Parameters<typeof checkProductConditions>[0]['send'], limit = 8192) {
  const controller = new AbortController();
  const store = {
    begin: vi.fn(() => ({ kind: 'start' }) as const),
    finish: vi.fn(() => true),
  };
  const check = checkProductConditions({
    store,
    text: 'Проверь ещё раз «можно с рук»',
    clarification: 'теперь без Авито',
    sessionId: 'sample',
    inputLimit: limit,
    signal: controller.signal,
    current: () => true,
    send,
  });
  return { check, store, controller };
}
const data = { mode: 'new', markets: ['wildberries'], used: 'new', position: null };
test('два запроса во время одного решения и последующий повтор разделяют расход', async () => {
  const complete = Promise.withResolvers<LlmResult>();
  const send = vi.fn(async () => complete.promise);
  const { check, store } = gate(send);
  const a = check(),
    b = check();
  expect(store.begin).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
  complete.resolve({ ...answer, text: JSON.stringify(data) });
  const expected = { kind: 'allowed', mode: 'new', markets: ['wildberries'], allowUsed: false };
  expect(await Promise.all([a, b, check()])).toEqual([expected, expected, expected]);
  expect(send).toHaveBeenCalledOnce();
  expect(store.finish).toHaveBeenCalledOnce();
});
test('нет денег, нет ответа или недостаточно окна — вызов не повторяется', async () => {
  for (const [limit, expected] of [
    [8192, 'unavailable'],
    [1, 'clarify'],
  ] as const) {
    const send = vi.fn(async () => undefined);
    const { check } = gate(send, limit);
    expect((await check()).kind).toBe(expected);
    expect((await check()).kind).toBe(expected);
    expect(send).toHaveBeenCalledTimes(limit === 1 ? 0 : 1);
  }
});
test('отзыв во время проверки и старый формат с одной площадкой', async () => {
  const previous = {
    kind: 'found',
    ids: [91, 90],
    selection: { items: [], query: 'личное', marketplace: 'ozon' },
  } as const;
  const send = vi.fn(async (request: LlmRequest) => {
    const input = JSON.parse(request.messages[0]!.text!);
    expect(input.previous).toEqual({ markets: ['ozon'], allowUsed: false });
    expect(input.amendments).toEqual(['теперь без Авито']);
    expect(JSON.stringify(input)).not.toMatch(/личное|с рук/);
    return {
      ...answer,
      text: JSON.stringify({ mode: 'continue', used: 'keep', markets: 'keep', position: null }),
    };
  });
  expect(await gate(send).check(previous)).toMatchObject({ markets: ['ozon'], allowUsed: false });
  const { check, controller, store } = gate(send);
  const pending = check(previous);
  controller.abort();
  expect(await pending).toEqual({ kind: 'unavailable' });
  expect(store.finish).not.toHaveBeenCalled();
  expect((await check(previous)).kind).toBe('unavailable');
  expect(send).toHaveBeenCalledTimes(2);
});
