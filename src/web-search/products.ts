import { cleanText } from './public-page';
import { publicUrl } from './public-resource';
import { marketplaceDomains, marketplaces, type Marketplace } from './types';

export interface ProductOffer {
  url: string;
  title: string;
  price?: number;
  conditionalPrice?: number;
  payment?: string;
  available?: boolean;
  seller?: string;
  variant?: string;
  city?: string;
  delivery?: string;
  condition?: string;
  checkedAt?: string;
}

const paths: Record<Marketplace, RegExp> = {
  ozon: /^\/product\/(?:[^/]+-)?(\d+)\/?$/iu,
  wildberries: /^\/catalog\/(\d+)\/detail\.aspx\/?$/iu,
  yandex_market: /^\/(?:product(?:--[^/]+)?|card)\/(?:[^/]+\/)?(\d+)\/?$/iu,
};
export function productLink(value: string) {
  const url = publicUrl(value);
  if (!url || url.protocol !== 'https:') return;
  for (const marketplace of marketplaces) {
    const domain = marketplaceDomains[marketplace];
    if (url.hostname !== domain && url.hostname !== 'www.' + domain) continue;
    const id = paths[marketplace].exec(url.pathname)?.[1];
    if (!id) return;
    const variant = url.searchParams.get('sku');
    url.search = variant && /^\d{1,20}$/u.test(variant) ? 'sku=' + variant : '';
    return { marketplace, id, url: url.href };
  }
}
function normalized(value: string) {
  return value
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/(\d)\s*\/\s*(\d)/gu, '$1/$2')
    .replace(
      /(\d)\s*(гб|gb|тб|tb)(?!\p{L})/giu,
      (_, n: string, u: string) => n + (/тб|tb/iu.test(u) ? 'tb' : 'gb'),
    )
    .replace(/[^\p{L}\p{N}/]+/gu, ' ')
    .trim();
}
const accessory =
  /(?:^|\s)(?:чехол|чехлы|защитное стекло|накладка|ремешок для|пленка для|запчасти для|аксессуар|case for)(?:\s|$)/iu;
const used = /уцен[ке]|восстановлен|б\/у|бывш\p{L}* в употреблении|refurbished/iu;
const conditionWords =
  /по (?:\S+ )?карт|с (?:\S+ )?карт|кошел|подписк|карт(?:а|ой) (?:ozon|wb|яндекс)|с промокод|в рассрочку/iu;
const priceExpression =
  /(?:до|не (?:дороже|более)|бюджет(?:ом)?|максимум)\s*[:—-]?\s*(\d{1,3}(?:[ \u00a0]\d{3})+|\d+)\s*(тыс|[кk](?!\p{L}))?/iu;
export function priceLimit(text: string) {
  const m = priceExpression.exec(text);
  if (!m) return;
  const value = Number(m[1]!.replace(/\s/gu, '')) * (m[2] ? 1000 : 1);
  if (value > 0 && value <= 100_000_000) return value;
}
/** Сохраняем явные требования, даже если при сокращении строки модель их потеряла. */
export function productQuery(query: string, authorText: string) {
  // Число уже передаётся как budget. В строку провайдеру достаточно отправить товар и условия.
  const limit = priceLimit(authorText);
  if (limit !== undefined && priceLimit(query) === limit) {
    query = query.replace(priceExpression, ' ').replace(/₽/gu, ' ').replace(/\s+/gu, ' ').trim();
  }
  const words = normalized(query);
  const direct = normalized(authorText.replace(/https?:\/\/\S+|\[(?:club|id)\d+\|[^\]]+\]/giu, ''));
  const requirements =
    direct.match(
      /(?<![\p{N}\p{L}])(?:\d{1,2}\/\d{2,4}(?:gb)?|[a-z]{1,5}\d{1,4}[a-z]*|\d{1,4}(?:gb|tb)|без карты|в наличии)(?![\p{N}\p{L}])/gu,
    ) ?? [];
  const missing = [...new Set(requirements.filter((term) => !words.includes(term)))];
  return [query, ...missing].join(' ');
}

export function requestedMarket(text: string) {
  const matches = marketplaces.filter((m) =>
    ({
      ozon: /(?:^|[^\p{L}])(?:ozon|озон\p{L}*)(?!\p{L})/iu,
      wildberries: /(?:^|[^\p{L}])(?:вб|wb|wildberries|вайлдберри[зс])(?!\p{L})/iu,
      yandex_market: /(?:^|[^\p{L}])(?:яндекс[ .-]?)?маркет(?:а|е|у)?(?!\p{L})|market\.yandex/iu,
    })[m].test(text.replace(/https?:\/\/\S+/giu, '')),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/** Для повторного сравнения в ответе нужна та же модель, даже если поисковик переставил карточки. */
export function sameProduct(
  previous: { title: string; variant?: string; condition?: string },
  offer: ProductOffer,
) {
  if (previous.condition !== offer.condition || previous.variant !== offer.variant) return false;
  const title = normalized(previous.title);
  const actual = normalized(offer.title);
  return (
    title === actual ||
    (matchesProduct(title, offer) &&
      matchesProduct(actual, { url: offer.url, title: previous.title }) &&
      title.split(' ').every((token) => actual.split(' ').includes(token)))
  );
}

function matchesProduct(query: string, offer: ProductOffer) {
  const need = normalized(query);
  const card = normalized(offer.title + ' ' + (offer.variant ?? ''));
  if (!card || (!accessory.test(need) && accessory.test(card))) return false;
  if (used.test(card + ' ' + (offer.condition ?? '')) !== used.test(need)) return false;
  const identity = need.replace(/(?:до|не дороже|бюджет|максимум)\s*[\d ]+(?:тыс\p{L}*)?/gu, '');
  const tokens = identity.split(' ');
  const actual = card.split(' ');
  const strict = tokens.filter((t) =>
    /^(?:[\p{L}]*\d+\p{L}*\d*\p{L}*|\d+\/\d+(?:gb)?|(?!ozon$|wb$|wildberries$|market$|yandex$|rub$|for$|the$)[a-z]{2,}|мини|плюс|станция|часы|ноутбук|телевизор|пылесос|наушники|черный|белый|синий|красный)$/u.test(
      t,
    ),
  );
  if (!strict.length && !tokens.some((word) => word.length > 2 && actual.includes(word)))
    return false;
  if (!strict.every((token) => actual.includes(token) || actual.includes(token + 'gb')))
    return false;
  if (
    strict.some((t) => /\d/u.test(t)) &&
    actual.some((t) => /^(?:pro|max|ultra|plus|lite)$/u.test(t) && !tokens.includes(t))
  )
    return false;
  return true;
}

export function selectProducts(
  query: string,
  candidates: readonly ProductOffer[],
  budget = priceLimit(query),
  limit = 3,
): ProductOffer[] {
  const seen = new Set<string>();
  // Первый вариант каждой площадки участвует в сравнении, даже если у одной много продавцов.
  const valid = candidates
    .filter((item) => {
      const ref = productLink(item.url);
      if (!ref || item.available === false || !matchesProduct(query, item)) return false;
      if (
        (budget !== undefined || /без (?:карты|подписки|кошелька)/iu.test(query)) &&
        (item.price === undefined ||
          item.price <= 0 ||
          (budget !== undefined && item.price > budget))
      )
        return false;
      if (/в наличии/iu.test(query) && item.available !== true) return false;
      const key = JSON.stringify([
        ref.marketplace,
        ref.id,
        item.seller,
        item.variant,
        new URL(ref.url).search,
      ]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  const first = new Set<Marketplace>();
  const representatives = valid.filter((o) => {
    const store = productLink(o.url)!.marketplace;
    if (first.has(store)) return false;
    first.add(store);
    return true;
  });
  return [...representatives, ...valid.filter((o) => !representatives.includes(o))].slice(0, limit);
}

export function readOffer(url: string, title: string, text: string): ProductOffer | undefined {
  const ref = productLink(url);
  if (!ref || !text) return;
  const lines = text
    .split(/[\n;|]+|,\s+(?=\d|(?:по|без|с) карт|обычн)/iu)
    .map((l) => cleanText(l, 480))
    .filter(Boolean);
  const name = cleanText(title || lines[0] || '', 150);
  if (
    !name ||
    /доступ ограничен|подтвердите,? что вы|введите код с картинки|captcha|access denied|ошибка 404|страница не найдена/iu.test(
      name,
    )
  )
    return;
  const offer: ProductOffer = { url: ref.url, title: name, checkedAt: new Date().toISOString() };
  const field = (pattern: RegExp) => lines.map((line) => pattern.exec(line)?.[1]).find(Boolean);
  const seller = field(/^продавец\s*[:—-]\s*(.{1,60})/iu);
  const city = field(/^(?:город|регион)\s*[:—-]\s*(.{1,60})/iu);
  const delivery = field(/^доставка\s*[:—-]\s*(.{1,100})/iu);
  const variant = field(/^(?:вариант|память|комплектация)\s*[:—-]\s*(.{1,60})/iu);
  if (seller) offer.seller = seller;
  if (city) offer.city = city;
  if (delivery) offer.delivery = delivery;
  if (variant) offer.variant = variant;
  const description = lines.filter((l) => !/^отзыв/iu.test(l)).join(' ');
  if (/нет в наличии|нет в продаже|распродан|закончился/iu.test(description))
    offer.available = false;
  else if (/в наличии|есть в продаже/iu.test(description)) offer.available = true;
  if (used.test(name) || lines.some((l) => /^состояние/iu.test(l) && used.test(l)))
    offer.condition = 'уценка или б/у';
  else if (lines.some((l) => /^состояние\s*:?\s*нов/iu.test(l))) offer.condition = 'новый';
  const regular = new Set<number>();
  for (const line of lines) {
    if (
      /^(?:доставка|отзыв|продавец|старая цена|скидка|экономия|похожие товары|комментарий|бонусы)/iu.test(
        line,
      )
    )
      continue;
    const prices = [...line.matchAll(/(\d{1,3}(?: \d{3})+|\d+)\s*(?:₽|руб(?:\.|лей)?|RUB)/giu)];
    for (const [index, price] of prices.entries()) {
      const n = Number(price[1]!.replaceAll(' ', ''));
      if (!Number.isSafeInteger(n) || n <= 0) continue;
      const prev = prices[index - 1];
      const label = line.slice(prev ? prev.index + prev[0].length : 0, price.index);
      const after = prices.length === 1 ? line.slice(price.index + price[0].length) : '';
      if (/(?:^|\s)(?:от|до|вместо)\s*$/iu.test(label) || /в месяц|\/мес/iu.test(after)) continue;
      const labelText = label + ' ' + after;
      if (conditionWords.test(labelText) && !/без карт/iu.test(labelText)) {
        offer.conditionalPrice = n;
        offer.payment = /кошел/iu.test(labelText)
          ? 'кошелёк'
          : /подписк/iu.test(labelText)
            ? 'подписка'
            : /карт/iu.test(labelText)
              ? 'карта'
              : 'особые условия';
      } else regular.add(n);
    }
  }
  if (regular.size === 1) offer.price = [...regular][0]!;
  return offer;
}
