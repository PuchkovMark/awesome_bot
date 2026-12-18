import type { Marketplace } from '../../src/web-search/types';

export function row(shop: Marketplace, number: string, title = 'Galaxy A56 8/256') {
  const url = {
    ozon: 'https://www.ozon.ru/product/item-' + number + '/',
    wildberries: 'https://www.wildberries.ru/catalog/' + number + '/detail.aspx',
    yandex_market: 'https://market.yandex.ru/card/model/' + number,
    avito: 'https://www.avito.ru/' + number,
  }[shop];
  return { url, title, excerpt: '' };
}
export function html(url: string, body: string) {
  return { kind: 'ok' as const, url, type: 'text/html', body: Buffer.from(body) };
}
export function card(url: string, title = 'Galaxy A56 8/256', price = '29 000 ₽', extra = '') {
  return html(
    url,
    '<h1>' +
      title +
      '</h1><p>Продавец: Магазин</p><p>Город: Москва</p><p>Вариант: 8/256</p><p>В наличии</p><p>' +
      price +
      '</p>' +
      extra,
  );
}
export function jsonFile(url: string, data: object) {
  return {
    kind: 'ok' as const,
    url,
    type: 'application/json',
    body: Buffer.from(JSON.stringify(data)),
  };
}
export const control = new AbortController().signal;
export const base = { kind: 'product' as const, query: 'Galaxy A56', marketplace: 'ozon' as const };
