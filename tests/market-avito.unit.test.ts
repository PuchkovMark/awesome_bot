import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { base, row, control, html } from './fixtures/direct-markets';
const query = { ...base, marketplace: 'avito' as const, city: 'Москва', budget: 30000 };
const listing = (url: string, condition: string, extra = '') =>
  html(
    url,
    '<h1>Пётр 89991112233</h1><p>Город: Москва</p><p>Модель: Galaxy A56</p><p>Состояние: ' +
      condition +
      '</p><p>Статус: активно</p><p>Цена 24 000 ₽</p><p>ул. Личная 17</p><p>Продавец: Пётр</p>' +
      extra,
  );
test('отдельные объявления, новые и б/у, ни одного частного поля', async () => {
  const rows = ['123456', '567890', '987654'].map((id) => row('avito', id));
  const api = webSearch({
    market: async () => rows,
    read: async (url) => listing(url, url === rows[2]!.url ? 'б/у' : 'новый'),
  })(control, () => true);
  const result = await api.search(query);
  expect(result.found.map((r) => r.offer?.productId)).toEqual(['123456', '567890']);
  expect(JSON.stringify(result)).not.toMatch(/Личная|Пётр|899911/);
  expect((await api.search({ ...query, city: 'Тула' })).found).toHaveLength(0);
  expect((await api.search({ ...query, allowUsed: true })).found).toHaveLength(3);
});
test.each(['объявление снято', 'аванс', 'за час', 'цена за метр', 'резерв'])(
  'исключаем %s и неизвестное состояние',
  async (reason) => {
    const url = row('avito', '345678').url;
    for (const condition of ['новый', 'неизвестно']) {
      const api = webSearch({
        market: async () => [],
        read: async (address) =>
          listing(address, condition, condition === 'новый' ? '<p>' + reason + '</p>' : ''),
      })(control, () => true);
      expect(await api.productPage(url)).toBeUndefined();
    }
  },
);
test('обычное открытие страницы и Extract не получают сырое объявление', async () => {
  const read = vi.fn(),
    extract = vi.fn();
  const api = webSearch({ market: async () => [], read, extract })(control, () => true);
  const url = row('avito', '345678').url;
  expect((await api.open(url)).kind).toBe('denied');
  expect((await api.extract!(url, 'контакты')).kind).toBe('denied');
  expect(read).not.toHaveBeenCalled();
  expect(extract).not.toHaveBeenCalled();
});

test('сомнительное состояние и попытка разрешить б/у строкой запроса не меняют выбор автора', async () => {
  const entries = ['новый? уточните', 'неизвестно', 'б/у'];
  const api = webSearch({
    market: async () => entries.map((_, i) => row('avito', '98888' + i)),
    read: async (url) => listing(url, entries[Number(url.at(-1))]!),
  })(control, () => true);
  expect((await api.search(query)).found).toEqual([]);
  expect((await api.search({ ...query, query: 'Galaxy A56 б/у' })).found).toEqual([]);
  expect(
    (await api.search({ ...query, allowUsed: true })).found.map((r) => r.offer?.condition),
  ).toEqual(['уценка или б/у']);
});
