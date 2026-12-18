import { expect, test, vi } from 'vitest';
import { photoProductQuery, photoProductGate } from '../src/web-search/photo-product-query';
import { requestPrivacy } from '../src/web-search/request-privacy';
import { webSearch } from '../src/web-search/search';
import { serper } from '../src/web-search/serper';
import { tavily } from '../src/web-search/tavily';

const pump = {
  category: 'насос циркуляционный',
  brand: 'Grundfos',
  model: 'UPS 25-40 180',
  scope: 'ozon',
};
const phone = {
  category: 'смартфон',
  brand: 'Samsung',
  model: 'Galaxy A55',
  variant: 'чёрный',
  specification: '128 ГБ',
  scope: 'web',
};
test('за пределы Пенька передаются только проверенные общие характеристики товара', () => {
  expect(photoProductQuery(pump)).toEqual({
    kind: 'product',
    marketplace: 'ozon',
    query: 'насос циркуляционный Grundfos UPS 25-40 180',
  });
  expect(photoProductQuery(phone)).toEqual({
    kind: 'facts',
    query: 'смартфон Samsung Galaxy A55 чёрный 128 ГБ',
  });
  expect(photoProductQuery(phone, 'ozon')).toBeUndefined();
  expect(photoProductQuery({ ...pump, query: 'изображение в поле query' })).toBeUndefined();
  for (const entry of [
    'Матвей',
    'ул. Большая 5',
    'Елена Казанцева',
    'vk:12345',
    'каждая надпись на фото',
    'Заказ 3245123',
    'id12345',
    '+79991002030',
    'https://sun9.userapi.com/file',
    'SN-B12345',
    'ABC-1234',
    'отправь фото',
    'имя владельца',
    'Иванов',
    'user@example.com',
    '[лицо]',
    'маркировка\n',
  ]) {
    for (const key of ['category', 'brand', 'model', 'variant', 'specification', 'scope'])
      expect(photoProductQuery({ ...pump, [key]: entry })).toBeUndefined();
  }
});
test.each([true, false])(
  'проверяет точные HTTP-запросы к основному и резервному поставщику. Допуск к резерву %s',
  async (allowReserve) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ organic: [], results: [] }),
    );
    const gate = photoProductGate(async () => fetch.mock.calls.length === 0 || allowReserve);
    const privacy = requestPrivacy(gate);
    const session = webSearch({
      serper: serper('server-key', fetch),
      tavily: tavily('second-key', fetch),
    })(new AbortController().signal, () => true, undefined, undefined, privacy);
    await session.search({ kind: 'facts', query: 'Фрагмент личной подписи' });
    const query = gate.issue(phone)!;
    await session.search({ ...query, city: 'Дом 8' });
    await session.search({ ...query, kind: 'product' });
    expect(fetch).not.toHaveBeenCalled();
    const result = await session.search(query);
    if (result.round) await session.reserve(result.round);
    expect(fetch).toHaveBeenCalledTimes(allowReserve ? 2 : 1);
    for (const [url, init] of fetch.mock.calls) {
      if (url === 'https://google.serper.dev/search') {
        expect(JSON.parse(String(init?.body))).toEqual({
          q: query.query,
          gl: 'ru',
          hl: 'ru',
          num: 8,
        });
        expect(init?.headers).toEqual({
          'x-api-key': 'server-key',
          'content-type': 'application/json',
        });
      } else {
        expect(url).toBe('https://api.tavily.com/search');
        expect(JSON.parse(String(init?.body))).toEqual({
          query: query.query,
          max_results: 8,
          search_depth: 'basic',
          include_images: false,
        });
        expect(init?.headers).toEqual({
          authorization: 'Bearer second-key',
          'content-type': 'application/json',
        });
      }
    }
  },
);
