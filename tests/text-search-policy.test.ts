import { expect, test, vi } from 'vitest';
import { requestPrivacy } from '../src/web-search/request-privacy';
import { articleUrl, webSearch } from '../src/web-search/search';
import type { SearchQuery } from '../src/web-search/types';
import { photoProductGate } from '../src/web-search/photo-product-query';

const context = JSON.stringify({
  current: { text: 'Пенёк, найди весь текст из моей просьбы в Воронеже' },
  profile: { name: 'Иванова', email: 'sales@example.org' },
  document: 'Скрытая деталь 3505990037',
  chatSummaries: [{ text: 'Ozon сайт Воронеж +79992345678 3505990037' }],
});
const signal = new AbortController().signal;
test.each([
  'весь текст из моей просьбы в Воронеже',
  'sales@example.org',
  'vk:4141',
  '[id411|тест]',
  'улица Лесная, 15',
  '+79992345678',
  'улица Иванова, 5',
  'товар 3505990037',
])('текстовый запрос и резерв передают только аргументы инструмента %s', async (query) => {
  const guard = requestPrivacy();
  guard.observe(context);
  guard.observeEnrichment(context);
  guard.observe('Воронеж', true);
  const main = vi.fn(async (_query: SearchQuery) => 'quota' as const);
  const backup = vi.fn(async (_query: SearchQuery) => []);
  const session = webSearch({ serper: main, tavily: backup })(
    signal,
    () => true,
    undefined,
    undefined,
    guard,
  );
  const result = await session.search({ kind: 'facts', query });
  expect(result.status).not.toBe('denied');
  for (const call of [main, backup]) {
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0]?.[0]).toMatchObject({ query });
    expect(JSON.stringify(call.mock.calls)).not.toContain('Скрытая деталь');
  }
});

test.each([
  'token=example.org',
  'https://vk.com/private',
  'Bearer temporary',
  'ключ: учебный',
  'sk-fake-example',
  'ak_live_test_value',
])('служебные данные не оказываются у поставщика %s', async (query) => {
  const serper = vi.fn(async () => []);
  const session = webSearch({ serper })(signal, () => true, undefined, undefined, requestPrivacy());
  expect((await session.search({ kind: 'facts', query })).status).toBe('denied');
  expect(serper).not.toHaveBeenCalled();
});

test('тот же номер и город из сводки проходят через товарный поиск, смена площадки запрещена', async () => {
  const guard = requestPrivacy();
  guard.observe(context);
  const target = 'https://www.ozon.ru/product/3505990037/';
  expect(guard.url(target)).toBe(true);
  const service = vi.fn(async (_query: SearchQuery) => [
    { url: target, title: 'Протеиновое пиво', excerpt: '' },
  ]);
  const read = vi.fn(async (_url: string) => ({
    kind: 'limit' as const,
    reason: 'redirect' as const,
  }));
  const config = { market: service, serper: service, read };
  const session = webSearch(config)(signal, () => true, undefined, undefined, guard);
  const result = await session.search({
    kind: 'product',
    query: 'протеиновое пиво',
    city: 'Воронеж',
    marketplace: 'ozon',
  });
  expect(service).toHaveBeenCalledOnce();
  expect(read.mock.calls[0]?.[0]).toBe(target);
  expect(result.round?.product?.mentions).toMatchObject([{ url: target }]);
  expect(guard.url('https://127.0.0.1/private')).toBe(false);
  expect(guard.url('https://example.org/abc?token=test')).toBe(false);
  expect(guard.url('https://www.ozon.ru/product/3505990038/', undefined, target)).toBe(false);
});

test('фото сохраняет обезличивание и строгий режим можно вернуть', () => {
  for (const guard of [
    requestPrivacy(photoProductGate(async () => true)),
    requestPrivacy(undefined, undefined, true),
  ]) {
    guard.observe(context);
    expect(guard.allows('Иванова')).toBe(false);
    expect(guard.allows('sales@example.org')).toBe(false);
    expect(guard.url('https://www.ozon.ru/product/3505990037/')).toBe(false);
  }
});

test('длинные названия в адресе статьи или товара допустимы, ключ в пути или параметре закрыт', () => {
  const guard = requestPrivacy();
  for (const url of [
    'https://www.ozon.ru/product/samsung-galaxy-a56-8-256-gb-1234567890/',
    'https://example.org/news-about-the-avengers-and-doctor-doom-2026/',
  ]) {
    expect(guard.url(url)).toBe(true);
    expect(articleUrl(url)).toBe(url);
    expect(guard.url(url + '?code=' + 'x'.repeat(36))).toBe(false);
    expect(guard.url(url + 'sk-example')).toBe(false);
    expect(guard.url(url + 'y'.repeat(36))).toBe(false);
  }
});
