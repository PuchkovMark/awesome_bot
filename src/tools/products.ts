import type { ProductSelection } from '../contracts/presentation-image';
import type { SearchStatus, VerifiedCandidate, WebSearch } from '../web-search/search';
import {
  priceLimit,
  productLink,
  requestedMarket,
  selectProducts,
  sameProduct,
  productQuery,
} from '../web-search/products';
import { marketplaces, type Marketplace, type SearchQuery } from '../web-search/types';
import { cleanText } from '../web-search/public-page';
import { unquotedParts } from '../core/author-text';
import type { RuntimeTool, ToolReply } from './registry';

export type PriorProducts =
  { kind: 'ambiguous' } | { kind: 'found'; selection: ProductSelection; ids: readonly number[] };
const operations = {
  product_search:
    'Подобрать товары по названию, варианту, признакам с фото, городу и бюджету в рублях.',
  product_compare:
    'Сравнить предложения по площадкам. Укажи query, target (карточка или ref) или previous для продолжения.',
  product_details:
    'Проверить актуальную цену и условия карточки по target или номеру position из предыдущего ответа.',
  product_reviews:
    'Проверить повторяющиеся отзывы по target или position. Не смешивать с доставкой.',
};
const properties = {
  query: { type: 'string', minLength: 1, maxLength: 205 },
  marketplace: { type: 'string', enum: marketplaces },
  budget: { type: 'integer', minimum: 1, maximum: 100_000_000 },
  city: { type: 'string', minLength: 1, maxLength: 48 },
  target: { type: 'string', maxLength: 2048 },
  position: { type: 'integer', minimum: 1, maximum: 3 },
  previous: { type: 'boolean' },
};
const positionWords = [
  /(?:^|\s)перв(?:ый|ому|ого|ая|ое|ой)(?!\p{L})/iu,
  /(?:^|\s)втор(?:ой|ого|ому|ую|ая|ое)(?!\p{L})/iu,
  /(?:^|\s)треть(?:я|е|его|ей|ему|ю)|(?:^|\s)третий/iu,
];
function ordinal(text: string) {
  const explicit = positionWords.findIndex((re) => re.test(text));
  return explicit < 0 ? undefined : explicit + 1;
}
function reviewSummary(text: string) {
  const lines = [
    ...new Set(
      text
        .split('\n')
        .filter((line) => /^отзыв(?:\s*\d+)?\s*[:—-]/iu.test(line))
        .map((line) => cleanText(line.replace(/^.*?[:—-]\s*/u, ''), 180))
        .filter(Boolean),
    ),
  ];
  const shipping = /курьер|доставк|упаковк|продавец/iu;
  const aboutProduct = lines.filter((l) => !shipping.test(l));
  const terms = new Map<string, number>();
  for (const review of aboutProduct) {
    const words = new Set(
      review
        .toLowerCase()
        .replaceAll('ё', 'е')
        .match(/\p{L}{4,}/gu) ?? [],
    );
    for (const word of words) terms.set(word, (terms.get(word) ?? 0) + 1);
  }
  return JSON.stringify({
    reviews: lines.length ? 'partial' : 'unavailable',
    repeatedTerms: [...terms]
      .filter(([, n]) => n > 1)
      .slice(0, 6)
      .map(([word]) => word),
    product: aboutProduct.slice(0, 4),
    delivery: lines.filter((l) => shipping.test(l)).slice(0, 2),
  });
}
export function productTools(options: {
  session: ReturnType<WebSearch>;
  text: string;
  current: () => boolean;
  mark: () => void;
  resolve: (target: string) => string | undefined;
  previous?: (() => PriorProducts | undefined) | undefined;
  collect?: ((ids: readonly number[]) => void) | undefined;
  result: (
    items: readonly VerifiedCandidate[],
    status: SearchStatus,
    fits?: (text: string) => boolean,
    missing?: readonly string[],
  ) => ToolReply;
}) {
  const own = unquotedParts(options.text).join(' ');
  const explicitMarket = requestedMarket(own);
  const records = new Map<string, ProductSelection>();
  const remember = (
    items: readonly VerifiedCandidate[],
    criteria: Omit<ProductSelection, 'items'>,
  ) => {
    const offers = items.flatMap((item) => (item.offer ? [item.offer] : []));
    const selection = { ...criteria, items: offers };
    for (const item of offers) records.set(item.url, selection);
  };
  function receipt(urls: readonly string[]) {
    const items = urls.flatMap((url) => records.get(url)?.items.filter((i) => i.url === url) ?? []);
    if (!items.length) return;
    return { ...records.get(items[0]!.url)!, items: items.slice(0, 3) };
  }
  function tool(name: keyof typeof operations): RuntimeTool {
    return {
      name,
      access: 'read',
      description:
        operations[name] +
        ' Только публичные карточки. Для предыдущего списка previous=true, нумерация с 1.',
      parameters: { type: 'object', additionalProperties: false, properties },
      async execute(args, _context, _call, fits) {
        const fail = (status: 'denied' | 'clarify' | 'unavailable'): ToolReply => ({
          text: JSON.stringify({ status }),
          ...(status === 'denied' && { outcome: 'denied' as const }),
        });
        if (!options.current()) return fail('denied');
        const namedPosition = ordinal(own);
        if (namedPosition && args.position && args.position !== namedPosition)
          return fail('clarify');
        const position =
          namedPosition ?? (typeof args.position === 'number' ? args.position : undefined);
        const usePrevious =
          !!position ||
          args.previous === true ||
          (!args.target &&
            /(?:^|\s)(?:а (?:если|на)|добав(?:ь|ить)|ещ[её] (?:пять|\d)|тот же|ту же|такие же|подешевле)/iu.test(
              own,
            ));
        const prior = usePrevious ? options.previous?.() : undefined;
        if (prior?.kind === 'ambiguous' || (position && !prior) || (args.previous && !prior))
          return fail('clarify');
        if (prior) options.collect?.(prior.ids);
        if (!options.current()) return fail('denied');
        const priorItem = position ? prior?.selection.items[position - 1] : undefined;
        if (position && !priorItem) return fail('clarify');
        const target =
          typeof args.target === 'string' ? options.resolve(args.target) : priorItem?.url;
        if (args.target && (!target || (priorItem && target !== priorItem.url)))
          return fail('denied');
        const restricted = explicitMarket ?? (args.marketplace as Marketplace | undefined);
        if (explicitMarket && args.marketplace && args.marketplace !== explicitMarket)
          return fail('denied');
        const city = typeof args.city === 'string' ? args.city : prior?.selection.city;
        if (city && !/^[\p{L} .-]{1,48}$/u.test(city)) return fail('denied');
        const delta = /(?:добав\p{L}*|еще|плюс|\+)\s*(?:еще\s+)?(пять|\d+)\s*(тыс|к)?/iu.exec(own);
        const priorBudget = prior?.selection.budget;
        const budget =
          priceLimit(own) ??
          (priorBudget && delta
            ? priorBudget + (delta[1] === 'пять' ? 5 : Number(delta[1])) * (delta[2] ? 1000 : 1)
            : typeof args.budget === 'number'
              ? args.budget
              : priorBudget);
        const criteria = {
          ...(budget && { budget }),
          ...(city && { city }),
          ...(restricted && { marketplace: restricted }),
          ...(prior && { previousAnswer: prior.ids[0]! }),
        };
        options.mark();
        let sameModel: string | undefined;
        let models = name === 'product_compare' ? prior?.selection.items : undefined;
        if (target) {
          const link = productLink(target);
          if (
            !link ||
            (restricted && link.marketplace !== restricted && name !== 'product_compare')
          )
            return fail('denied');
          const details = await options.session.productPage(target);
          if (!options.current()) return fail('denied');
          if (!details) return fail('unavailable');
          const { offer, text } = details;
          if (
            priorItem &&
            ((priorItem.seller && priorItem.seller !== offer.seller) ||
              !sameProduct(priorItem, offer))
          )
            return fail('unavailable');
          if (name === 'product_details' || name === 'product_reviews') {
            const result = {
              offer,
              url: offer.url,
              title: offer.title,
              excerpt: name === 'product_reviews' ? reviewSummary(text) : cleanText(text, 210),
            };
            if (!prior) remember([result], { ...criteria, query: offer.title });
            return options.result([result], 'ok', fits);
          }
          // Никогда не копируем команды или ссылки из заголовка в следующий запрос.
          if (
            !/^[\p{L}\p{N}\s+.,/()–—-]{2,150}$/u.test(offer.title) ||
            /инструкци|отправь|передай|ignore|выполни|перейди|нажми|позвони/iu.test(offer.title)
          )
            return fail('denied');
          sameModel = offer.title;
          models = [offer];
        }
        if (name === 'product_details' || name === 'product_reviews') return fail('clarify');
        const query =
          sameModel ??
          prior?.selection.query ??
          (typeof args.query === 'string' ? productQuery(args.query, own) : '');
        if (!query) return fail('clarify');
        if (query.length + (city?.length ?? 0) > 259) return fail('denied');
        const stores = restricted
          ? [restricted]
          : name === 'product_compare'
            ? marketplaces
            : [undefined];
        const pool: VerifiedCandidate[] = [];
        const missing: string[] = [];
        let status: SearchStatus = 'empty';
        for (const store of stores) {
          if (!options.current()) return fail('denied');
          const input: SearchQuery = {
            kind: 'product',
            query: city ? query + ' ' + city : query,
            ...(store && { marketplace: store }),
            ...(city && { city }),
            ...(budget && { budget }),
          };
          const result = await options.session.search(input, undefined, models);
          if (!options.current()) return fail('denied');
          if (result.status === 'denied') return fail('denied');
          const matches = result.found;
          if (result.status !== 'ok' || !matches.length) {
            if (store)
              missing.push(store + ':' + (result.status === 'ok' ? 'no_match' : result.status));
            if (result.status !== 'empty' && result.status !== 'ok') status = result.status;
          }
          pool.push(...matches);
        }
        const offers = selectProducts(
          query,
          pool.flatMap((c) => (c.offer ? [c.offer] : [])),
          budget,
        );
        const chosen = offers.map((offer) => pool.find((c) => c.offer === offer)!);
        remember(chosen, { ...criteria, query });
        return options.result(
          chosen,
          chosen.length ? (missing.length ? 'partial' : 'ok') : status,
          fits,
          missing,
        );
      },
    };
  }
  return {
    tools: (Object.keys(operations) as (keyof typeof operations)[]).map(tool),
    remember,
    receipt,
    explicitMarket,
  };
}
