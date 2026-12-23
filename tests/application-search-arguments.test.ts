import { conditionInstruction } from '../src/core/agent-loop/product-conditions';
import { expect, test, vi } from 'vitest';
import type { LlmResult } from '../src/llm/types';
import { webSearch } from '../src/web-search/search';
import type { SearchQuery } from '../src/web-search/types';
import { encodeTrace } from '../src/storage/trace-validation';
import { fixture, until, peer, mention, answer } from './helpers/application-response-fixture';
import { productClient } from './helpers/product-check';

function tool(name: string, id: string, args: object): LlmResult {
  return {
    kind: 'tool_calls',
    text: null,
    usage: { input: 5, output: 5 },
    calls: [{ id, name, arguments: JSON.stringify(args) }],
  };
}
const catalog = tool('find_tools', 'schema', { query: 'web_search' });
const query = 'Робот-пылесос Кварц';
const product = { query, kind: 'product', marketplace: 'ozon' };
function read(args: object, id = 'invalid', hide = false) {
  const run = 'await callTool("web_search",' + JSON.stringify(args) + ');';
  return tool('run_code', id, {
    finish: true,
    code: hide ? run + 'return {"ok":true};' : 'return ' + run,
  });
}

test.each([
  [peer, { query, marketplace: 'ozon' }, 'kind=product'],
  [peer, { kind: 'product', marketplace: 'ozon' }, 'query'],
  [41, { ...product, kind: 'facts' }, 'kind=product'],
  [peer, { ...product, period: 'today' }, 'kind=news'],
  [peer, { ...product, marketplace: 'other' }, 'схем'],
  [peer, { ...product, reserve: 'unknown' }, 'reserve'],
] as const)(
  'отклонённый поиск в %i можно исправить на следующем ходу, %o',
  async (destination, args, hint) => {
    const market = vi.fn(async (_q: SearchQuery) => []);
    const provider = vi.fn(async () => []);
    const app = await fixture({
      taskChoiceClient: productClient({ markets: ['ozon'] }),
      webSearch: webSearch({ market, serper: provider }),
    });
    try {
      if (destination === 41) {
        app.submit('Привет', 41, undefined, 41);
        await until(() => expect(app.sends.some((s) => s.peer_id === 41)).toBe(true));
        app.complete.mockClear();
      }
      app.complete
        .mockResolvedValueOnce(catalog)
        .mockResolvedValueOnce(read(args, 'invalid', true))
        .mockResolvedValueOnce(read(product, 'fixed'))
        .mockResolvedValueOnce({ ...answer, text: 'Подходящих предложений пока не вижу.' });
      const id = app.submit(
        (destination === peer ? mention + ' ' : '') + 'Найди робот-пылесос только на Ozon.',
        41,
        undefined,
        destination,
      );
      const trace = await app.trace(id, 12000, destination);
      const next = app.complete.mock.calls[2]![0];
      expect(next.tools?.some((t) => t.name === 'run_code')).toBe(true);
      expect(next.system).toContain('Запрос не отправлен');
      expect(next.system).toContain(hint);
      expect(app.complete.mock.calls[3]![0].system).not.toContain('Запрос не отправлен');
      expect(trace.payload.tools.filter((t) => t.name === 'web_search')).toMatchObject([
        { outcome: 'denied', searchDenial: 'invalid_arguments' },
        { outcome: 'success' },
      ]);
      expect(market).toHaveBeenCalledTimes(1);
      expect(market.mock.invocationCallOrder[0]).toBeGreaterThan(
        app.complete.mock.invocationCallOrder[2]!,
      );
      expect(market.mock.calls[0]![0].marketplace).toBe('ozon');
      expect(provider).not.toHaveBeenCalled();
      expect(trace.payload.publication.status).toBe('delivered');
      expect(JSON.stringify(trace.payload.tools)).not.toContain(query);
    } finally {
      await app.close();
    }
  },
);

test('вторая ошибка параметров завершает исправление, остаётся ответ персонажа', async () => {
  const provider = vi.fn(async () => []);
  const app = await fixture({ webSearch: webSearch({ serper: provider }) });
  try {
    app.complete
      .mockResolvedValueOnce(catalog)
      .mockResolvedValueOnce(read({ query }))
      .mockResolvedValueOnce(read({ query }, 'again', true))
      .mockResolvedValueOnce({ ...answer, text: 'Я не сумел составить запрос.' });
    const trace = await app.trace(app.submit(mention + ' Найди сведения о пылесосе.'), 10000);
    const final = app.complete.mock.calls[3]![0];
    expect(final.tools).toBeUndefined();
    expect(final.system).toContain('Запрос не отправлен');
    expect(final.system).not.toContain('Исправь параметры');
    expect(provider).not.toHaveBeenCalled();
    expect(trace.payload.publication.status).toBe('delivered');
    const withReason = (name: string, outcome: string, searchDenial?: string) => () =>
      encodeTrace(
        {
          ...trace.payload,
          tools: [
            { name, outcome, durationMs: 0, bytes: 0, ...(searchDenial && { searchDenial }) },
          ],
        },
        1000000,
      );
    expect(withReason('web_search', 'denied')).not.toThrow();
    expect(withReason('web_search', 'denied', 'invalid_arguments')).not.toThrow();
    expect(withReason('web_search', 'denied', query)).toThrow();
    expect(withReason('web_search', 'success', 'private_data')).toThrow();
    expect(withReason('run_code', 'denied', 'access_denied')).toThrow();
  } finally {
    await app.close();
  }
});

test.each([
  [{ ...product, marketplace: 'wildberries' }, 'restricted_choice'],
  [{ ...product, query: 'Пылесос token=example.org' }, 'private_data'],
  [{ ...product, chatId: 'foreign' }, 'access_denied'],
] as const)(
  'исправленный поиск заново проверяет условия, данные и доступ, %s',
  async (args, reason) => {
    const market = vi.fn(async () => []);
    const app = await fixture({
      taskChoiceClient: productClient({ markets: ['ozon'] }),
      webSearch: webSearch({ market }),
    });
    try {
      app.complete
        .mockResolvedValueOnce(catalog)
        .mockResolvedValueOnce(read({ query }))
        .mockResolvedValueOnce(read(args, 'retry', true))
        .mockResolvedValueOnce({ ...answer, text: 'Нужно уточнение.' });
      const trace = await app.trace(app.submit(mention + ' Найди пылесос только на Ozon.'), 10000);
      expect(market).not.toHaveBeenCalled();
      expect(trace.payload.tools.filter((t) => t.name === 'web_search')).toMatchObject([
        { searchDenial: 'invalid_arguments' },
        { searchDenial: reason },
      ]);
      const last = app.complete.mock.calls[3]![0];
      expect(last.system).toContain('Не повторяй этот поиск');
      expect(last.system).not.toContain('Исправь параметры');
      expect(JSON.stringify(trace.payload.tools)).not.toContain('example.org');
    } finally {
      await app.close();
    }
  },
);

test('вызов с артикулом и периодом новостей отклонён до проверки условий магазина', async () => {
  const market = vi.fn(async () => []);
  const client = productClient({ markets: ['ozon'] });
  const decision = vi.spyOn(client, 'complete');
  const app = await fixture({ taskChoiceClient: client, webSearch: webSearch({ market }) });
  try {
    app.complete
      .mockResolvedValueOnce(catalog)
      .mockResolvedValueOnce(read({ ...product, query: '1234', period: 'today' }))
      .mockResolvedValueOnce({ ...answer, text: 'Нужно уточнение.' });
    const trace = await app.trace(app.submit(mention + ' Карточка 1234 на Ozon.'), 10000);
    expect(trace.payload.tools.find((t) => t.name === 'web_search')).toMatchObject({
      searchDenial: 'invalid_arguments',
    });
    expect(market).not.toHaveBeenCalled();
    expect(decision.mock.calls.some(([r]) => r.system === conditionInstruction)).toBe(false);
  } finally {
    await app.close();
  }
});
