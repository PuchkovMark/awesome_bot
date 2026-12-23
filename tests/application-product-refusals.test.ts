import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { answer, fixture, mention, peer, until } from './helpers/application-response-fixture';
import type { LlmResult } from '../src/llm/types';
import type { SearchQuery } from '../src/web-search/types';
import { productClient } from './helpers/product-check';

function call(name: string, args: object, id: string): LlmResult {
  return {
    kind: 'tool_calls',
    text: null,
    usage: answer.usage,
    calls: [{ id, name, arguments: JSON.stringify(args) }],
  };
}
const catalog = (id: string) => call('find_tools', { query: 'product_search' }, id);
const run = (args: object, id = 'search') =>
  call(
    'run_code',
    { finish: true, code: 'return await callTool("product_search",' + JSON.stringify(args) + ')' },
    id,
  );
function environment() {
  const market = vi.fn(async (_q: SearchQuery) => []);
  return {
    market,
    options: {
      modelContextTokens: 64000,
      taskChoiceClient: productClient({ markets: ['ozon'] }),
      webSearch: webSearch({ market }),
    },
  };
}
test.each([
  [{ query: 'token=example.org', marketplace: 'ozon' }, 'private_data'],
  [{ query: 'смартфон', marketplace: 'wildberries' }, 'restricted_choice'],
  [{ query: 'смартфон', marketplace: 'unknown' }, 'invalid_arguments'],
  [{ query: 'смартфон', chatId: 'foreign' }, 'access_denied'],
] as const)('product_search сохраняет причину местного отказа %s', async (args, reason) => {
  const { market, options } = environment();
  const app = await fixture(options);
  try {
    app.complete
      .mockResolvedValueOnce(catalog('first'))
      .mockResolvedValueOnce(run(args))
      .mockResolvedValueOnce({ ...answer, text: 'Цены на смартфон проверить не получилось.' });
    const trace = await app.trace(app.submit(mention + ' Найди смартфон только на Ozon.'), 12000);
    const schema = app.complete.mock.calls[1]![0].messages.find(
      (m) => m.role === 'tool' && m.callId === 'first',
    );
    expect(JSON.parse(schema?.text ?? '{}').tools[0].description).toContain(
      'callTool("product_search", args)',
    );
    expect(market).not.toHaveBeenCalled();
    expect(trace.payload.tools.find((t) => t.name === 'web_search')).toMatchObject({
      outcome: 'denied',
      searchDenial: reason,
    });
    expect(app.complete.mock.calls[2]![0].system).toContain('Запрос не отправлен');
    expect(app.complete.mock.calls[2]![0].system).toContain('current.text');
    expect(JSON.stringify(trace.payload.tools)).not.toContain('example.org');
  } finally {
    await app.close();
  }
});

test('после смены товара отказ остаётся при текущем вопросе, прежнее сообщение не становится инструкцией', async () => {
  const { market, options } = environment();
  const app = await fixture(options);
  try {
    await app.journaled(app.submit('Искали протеиновое пиво. Ответь про него.', 42));
    const request = 'Найди смартфон только на Ozon.';
    app.complete
      .mockResolvedValueOnce(catalog('first'))
      .mockResolvedValueOnce(run({ query: 'token=example.org', marketplace: 'ozon' }))
      .mockResolvedValueOnce({ ...answer, text: 'Смартфон пока не проверил.' });
    const trace = await app.trace(app.submit(mention + ' ' + request), 12000);
    const last = app.complete.mock.calls[2]![0];
    const current = last.messages.findLast((m) => m.role === 'user');
    expect(JSON.parse(current?.text ?? '{}').current.text).toContain(request);
    expect(last.system).toContain('current.text');
    expect(last.system).not.toContain('протеиновое пиво');
    expect(market).not.toHaveBeenCalled();
    expect(trace.payload.publication.status).toBe('delivered');
  } finally {
    await app.close();
  }
});

test.each([peer, 41])(
  'после исправления параметров в %i до поставщика доходит только запрос на Ozon',
  async (destination) => {
    const { market, options } = environment();
    const app = await fixture(options);
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, destination);
        await until(() => expect(app.sends.some((s) => s.peer_id === destination)).toBe(true));
        app.complete.mockClear();
      }
      const query = 'протеиновое пиво';
      app.complete
        .mockResolvedValueOnce(catalog('first'))
        .mockResolvedValueOnce(run({ query, marketplace: 'unknown' }, 'bad'))
        .mockResolvedValueOnce(run({ query, marketplace: 'ozon' }, 'correct'))
        .mockResolvedValueOnce({ ...answer, text: 'Проверенных предложений пока нет.' });
      const id = app.submit(
        (destination === peer ? mention + ' ' : '') +
          'Проверь только на Ozon, есть ли ' +
          query +
          '.',
        41,
        undefined,
        destination,
      );
      const trace = await app.trace(id, 12000, destination);
      expect(trace.payload.tools.filter((t) => t.name === 'web_search')).toMatchObject([
        { outcome: 'denied', searchDenial: 'invalid_arguments' },
        { outcome: 'success' },
      ]);
      expect(app.complete.mock.calls[2]![0].system).toContain('Исправь параметры один раз');
      expect(app.complete.mock.calls[3]![0].system).not.toContain('Запрос не отправлен');
      expect(market).toHaveBeenCalledTimes(1);
      expect(market.mock.invocationCallOrder[0]).toBeGreaterThan(
        app.complete.mock.invocationCallOrder[2]!,
      );
      expect(market.mock.calls[0]![0]).toMatchObject({
        kind: 'product',
        marketplace: 'ozon',
        query,
      });
    } finally {
      await app.close();
    }
  },
);

const phone = 'Samsung Galaxy A56 8/256 ГБ';
test.each([peer, 41])(
  'в %i повтор схемы даёт один ход на чтение, модель и память взяты из просьбы',
  async (destination) => {
    const { market, options } = environment();
    const app = await fixture(options);
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, destination);
        await until(() => expect(app.sends.some((s) => s.peer_id === 41)).toBe(true));
        app.complete.mockClear();
      } else await app.journaled(app.submit('В прошлый раз искали ' + phone, 42));
      app.complete
        .mockResolvedValueOnce(catalog('first'))
        .mockResolvedValueOnce(catalog('second'))
        .mockResolvedValueOnce(run({ query: phone, marketplace: 'ozon' }))
        .mockResolvedValueOnce({ ...answer, text: 'Проверенных предложений пока нет.' });
      const id = app.submit(
        (destination === peer ? mention + ' ' : '') +
          'Найди только на Ozon ' +
          phone +
          '. Покажи цену без карты и с картой.',
        41,
        undefined,
        destination,
      );
      const trace = await app.trace(id, 12000, destination);
      expect(app.complete.mock.calls[2]![0].tools?.map((t) => t.name)).toEqual(['run_code']);
      expect(app.complete.mock.calls[2]![0].system).toContain('callTool("product_search"');
      expect(trace.payload.tools.map((t) => t.name)).toEqual([
        'find_tools',
        'web_search',
        'run_code',
      ]);
      expect(market).toHaveBeenCalledTimes(1);
      expect(market.mock.calls[0]![0]).toMatchObject({
        kind: 'product',
        marketplace: 'ozon',
        query: phone + ' без карты',
      });
      expect(trace.payload.publication.status).toBe('delivered');
    } finally {
      await app.close();
    }
  },
);

test('третий запрос той же товарной схемы приводит к ответу без инструментов и без обращения к магазину', async () => {
  const { market, options } = environment();
  const app = await fixture(options);
  try {
    app.complete
      .mockResolvedValueOnce(catalog('first'))
      .mockResolvedValueOnce(catalog('second'))
      .mockResolvedValueOnce(catalog('third'))
      .mockResolvedValueOnce({ ...answer, text: 'Товар не проверил.' });
    const trace = await app.trace(
      app.submit(mention + ' Проверь только на Ozon протеиновое пиво.'),
      12000,
    );
    expect(app.complete.mock.calls[2]![0].tools?.map((t) => t.name)).toEqual(['run_code']);
    expect(app.complete.mock.calls[3]![0].tools ?? []).toEqual([]);
    expect(trace.payload.tools.map((t) => t.name)).toEqual(['find_tools']);
    expect(market).not.toHaveBeenCalled();
    expect(trace.payload.publication.status).toBe('delivered');
  } finally {
    await app.close();
  }
});
