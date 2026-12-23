import type { IndexPage, IndexPosition } from './marketplaces/types';
import { cleanText } from './public-page';
import { publicUrl } from './public-resource';
import { matchesProduct } from './products';
import {
  marketplaceDomains,
  marketplaces,
  type Marketplace,
  type SearchCandidate,
  type SearchQuery,
} from './types';

export interface ProductMention {
  readonly url: string;
  readonly marketplace: Marketplace;
  readonly source: 'seller' | 'brand' | 'index';
  readonly excerpt: string;
}

export type ProductFailure = 'redirect' | 'timeout' | 'limit' | 'unavailable' | 'denied';
export interface ProductEvidence {
  hadCandidates?: true;
  readonly mentions: ProductMention[];
  readonly failures: Set<ProductFailure>;
  readonly candidates: IndexPosition[];
  readonly pages: IndexPage[];
}

export function productEvidence(): ProductEvidence {
  return { mentions: [], failures: new Set(), candidates: [], pages: [] };
}

export function productIdentity(query: SearchQuery) {
  return query.city && query.query.endsWith(' ' + query.city)
    ? query.query.slice(0, -query.city.length).trimEnd()
    : query.query;
}

export function mergeEvidence(target: ProductEvidence, extra: ProductEvidence) {
  if (extra.hadCandidates) target.hadCandidates = true;
  target.pages.push(...extra.pages);
  target.candidates.push(...extra.candidates);
  for (const item of extra.mentions) {
    if (target.mentions.length === 3) break;
    if (!target.mentions.some((known) => known.url === item.url)) target.mentions.push(item);
  }
  for (const reason of extra.failures) target.failures.add(reason);
}

// Только публичные каталоги внутри самой площадки. Страница поиска,
// произвольный раздел и редирект через промежуточный сайт не подходят.
const catalogs: Partial<Record<Marketplace, RegExp>> = {
  ozon: /^\/(brand|seller)\/[a-z0-9_-]{1,96}(?:\/[a-z0-9_-]{1,96}){0,3}\/?$/u,
  wildberries: /^\/(brands|seller)\/[a-z0-9_-]{1,96}\/?$/u,
  yandex_market: /^\/(brands?|business--[a-z0-9_-]{1,96}|shop--[a-z0-9_-]{1,96})\/\d{1,20}\/?$/u,
};

export function marketCatalog(marketplace: Marketplace, url: URL) {
  const host = marketplaceDomains[marketplace];
  if (url.protocol !== 'https:' || (url.hostname !== host && url.hostname !== 'www.' + host))
    return;
  return catalogs[marketplace]?.exec(url.pathname)?.[1];
}

export function productMention(
  query: SearchQuery,
  item: SearchCandidate,
): ProductMention | undefined {
  const url = publicUrl(item.url);
  if (!url || url.protocol !== 'https:') return;
  const marketplace = marketplaces.find((key) => {
    const host = marketplaceDomains[key];
    return url.hostname === host || url.hostname === 'www.' + host;
  });
  if (!marketplace || (query.marketplace && query.marketplace !== marketplace)) return;
  const path = marketCatalog(marketplace, url);
  if (!path) return;
  url.search = '';
  const identity = productIdentity(query);
  // Никогда не собираем «совпадение» из двух соседних позиций каталога.
  for (const text of [item.excerpt, item.title]) {
    for (const part of text.slice(0, 1800).split(/(?:[\n;|•…]+|\.\.\.|\.\s+)/u)) {
      const excerpt = cleanText(
        part.split(
          /(?:\d[\d\s.,]*(?:₽|руб|RUB)|цена|доставка|(?:нет )?в наличии|по карте|скидка)/iu,
          1,
        )[0]!,
        180,
      ).replace(/[\s,–—-]+$/u, '');
      if (
        !excerpt ||
        /[<>[\]@]|https?:|www\.|ref_|\p{L}\.[a-zа-я]{2,}|(?:\d[\s().-]*){10,}/iu.test(excerpt)
      )
        continue;
      if (!matchesProduct(identity, { title: excerpt, url: url.href }, true)) continue;
      return {
        marketplace,
        url: url.href,
        source: path.startsWith('brand') ? 'brand' : 'seller',
        excerpt,
      };
    }
  }
}
