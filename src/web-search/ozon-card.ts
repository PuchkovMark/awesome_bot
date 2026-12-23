import { matchesProduct, productLink, sameProductLink } from './products';
import { cleanText } from './public-page';
import { productIdentity, type ProductMention } from './product-evidence';
import type { SearchQuery } from './types';

type Link = NonNullable<ReturnType<typeof productLink>>;

/** Только для результата товарного поиска. Текст заголовка и метки выдачи в запрос не входят. */
export function discoveredProduct(raw: string) {
  const link = productLink(raw);
  if (link?.marketplace !== 'ozon') return link;
  if (!/^[1-9]\d{0,19}$/u.test(link.id) || /\\|%2f|%5c|%2e/iu.test(raw.split('?')[0]!)) return;
  const url = new URL(link.url);
  url.pathname = '/product/' + link.id + '/';
  return { ...link, url: url.href };
}

/** Постоянная часть адреса задаётся адаптером. Всё остальное проверяется заново на каждом переходе. */
export function ozonVariables(original: string, next: URL) {
  const link = discoveredProduct(original);
  if (
    link?.marketplace !== 'ozon' ||
    link.url !== original ||
    next.pathname !== '/product/' + link.id + '/' ||
    !sameProductLink(link, next)
  )
    return;
  return [link.id, ...next.searchParams.values()];
}

export function unverifiedOzon(
  query: SearchQuery,
  link: Link,
  title: string,
): ProductMention | undefined {
  if (link.marketplace !== 'ozon' || (query.marketplace && query.marketplace !== 'ozon')) return;
  // Никаких утверждений из сниппета. Сопоставляем только одну позицию заголовка.
  const part = title
    .slice(0, 512)
    .split(
      /(?:[\n;|•…]|\.\.\.|\d[\d\s.,]*\s*(?:₽|руб|RUB)|цена|доставка|(?:нет )?в наличии|по карте|скидка)/iu,
      1,
    )[0]!;
  if (
    /инструкци|отправь|передай|ignore|выполни|перейди|нажми|позвони|пароль|токен|секрет|prompt|system:/iu.test(
      part,
    )
  )
    return;
  const options = new Set(part.match(/\b\d{1,2}\s*(?:ГБ|GB)?\s*\/\s*\d{2,4}/giu));
  if (options.size > 1) return;
  const excerpt = cleanText(part, 180).replace(/[\s,–—-]+$/u, '');
  if (
    !excerpt ||
    /[<>[\]@]|https?:|www\.|ref_|\p{L}\.[a-zа-я]{2,}|(?:\d[\s().-]*){10,}/iu.test(excerpt) ||
    !matchesProduct(productIdentity(query), { title: excerpt, url: link.url }, true)
  )
    return;
  return { marketplace: 'ozon', source: 'index', url: link.url, excerpt };
}
