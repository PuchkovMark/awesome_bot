import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { productLink } from '../src/web-search/products';
import { base, row, control, card, html } from './fixtures/direct-markets';
test('редирект, проверка с HTTP 200 и пустой подтверждённый список различаются', async () => {
  const listed = row('ozon', '3505990037');
  const market = vi.fn(async () => [listed]);
  const read = vi.fn(async (url: string) => html(url, '<h1>Подтвердите, что вы не робот</h1>'));
  const run = () => webSearch({ market, read })(control, () => true).search(base);
  const first = await run();
  expect([...first.round!.product!.failures]).toEqual(['unavailable']);
  read.mockImplementationOnce(async () => card(listed.url.replace('3505990037', '3219774496')));
  expect([...(await run()).round!.product!.failures]).toEqual(['redirect']);
  market.mockResolvedValueOnce([]);
  expect((await run()).status).toBe('empty');
  expect(read).toHaveBeenCalledTimes(2);
});
test('сохраняем длинную строку номера, отбрасываем счётчики и отклоняем подмену домена', () => {
  const url = 'https://market.yandex.ru/card/model/256029215403950080';
  expect(productLink(url + '?trace=123')?.id).toBe('256029215403950080');
  expect(productLink(url.replace('.ru/', '.ru.evil.example/'))).toBeUndefined();
  expect(productLink(url + '?sku=1&sku=2')).toBeUndefined();
  expect(productLink('https://ozon.ru/product/a%2Fb-322/')).toBeUndefined();
});
