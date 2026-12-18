import type { ProductSelection } from '../contracts/presentation-image';
import type { SearchStatus, VerifiedCandidate, WebSearch } from '../web-search/search';
import {
  priceLimit,
  productLink,
  productUrl,
  requestedMarket,
  sameProduct,
  productQuery,
} from '../web-search/products';
import { marketplaces, type Marketplace, type SearchQuery } from '../web-search/types';
import { reviewSummary } from '../web-search/marketplaces/ozon';
import { productEvidence, type ProductEvidence } from '../web-search/product-evidence';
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
  target: {
    type: 'string',
    maxLength: 2048,
    description: 'Ссылка или артикул из просьбы, ref результата либо candidate из выдачи',
  },
  next: {
    type: 'string',
    maxLength: 32,
    description: 'Продолжить текущий поиск по pages[].next без изменения условий',
  },
  allowUsed: { type: 'boolean', description: 'Только если автор прямо просит рассмотреть б/у' },
  history: { type: 'boolean', description: 'Нужна история цен выбранного артикула WB' },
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
    product?: ProductEvidence,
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
    const selection = {
      ...criteria,
      items: offers.filter((item) => item.price && item.checkedAt && item.available !== false),
    };
    for (const item of selection.items) records.set(item.url, selection);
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
        ' Сверь вариант, комплект и город по карточке. Продолжай по pages[].next. Кандидат и выдержка не подтверждают цену. Историю цен отличай от текущей.',
      parameters: { type: 'object', additionalProperties: false, properties },
      async execute(args, _context, _call, fits) {
        const fail = (status: 'denied' | 'clarify' | 'unavailable'): ToolReply => ({
          text: JSON.stringify({ status }),
          ...(status === 'denied' && { outcome: 'denied' as const }),
        });
        if (!options.current()) return fail('denied');
        const position = typeof args.position === 'number' ? args.position : undefined;
        const usePrevious = position !== undefined || args.previous === true;
        const namedPosition = usePrevious ? ordinal(own) : undefined;
        if (namedPosition && position !== namedPosition) return fail('clarify');
        const prior = usePrevious ? options.previous?.() : undefined;
        if (prior?.kind === 'ambiguous' || (position && !prior) || (args.previous && !prior))
          return fail('clarify');
        if (prior) options.collect?.(prior.ids);
        if (!options.current()) return fail('denied');
        const priorItem = position ? prior?.selection.items[position - 1] : undefined;
        if (position && !priorItem) return fail('clarify');
        const cursor =
          typeof args.next === 'string' ? options.session.marketContinuation(args.next) : undefined;
        if (
          args.next &&
          (!cursor || usePrevious || args.target || args.query || name !== 'product_search')
        )
          return fail('denied');
        const requestedTarget =
          typeof args.target === 'string'
            ? args.target
            : typeof args.query === 'string' &&
                (/^[1-9]\d{0,19}$/u.test(args.query) || /^https?:/iu.test(args.query))
              ? args.query
              : undefined;
        const candidate = requestedTarget
          ? options.session.marketCandidate(requestedTarget)
          : undefined;
        const requiredMarket =
          explicitMarket ??
          prior?.selection.marketplace ??
          cursor?.marketplace ??
          candidate?.query.marketplace;
        const restricted = requiredMarket ?? (args.marketplace as Marketplace | undefined);
        if (requiredMarket && args.marketplace && args.marketplace !== requiredMarket)
          return fail('denied');
        if (restricted && !marketplaces.includes(restricted)) return fail('denied');
        const numeric = requestedTarget && /^[1-9]\d{0,19}$/u.test(requestedTarget);
        if (numeric && (!restricted || !explicitMarket)) return fail('clarify');
        if (numeric && !own.match(/\d+/gu)?.includes(requestedTarget)) return fail('denied');
        const target = requestedTarget
          ? (candidate?.url ??
            (numeric && restricted
              ? productUrl(restricted, requestedTarget)
              : options.resolve(requestedTarget)))
          : priorItem?.url;
        if (requestedTarget && (!target || (priorItem && target !== priorItem.url)))
          return fail('denied');
        const city =
          prior?.selection.city ??
          priorItem?.city ??
          cursor?.city ??
          candidate?.query.city ??
          (typeof args.city === 'string' ? args.city : undefined);
        if (city && typeof args.city === 'string' && city.toLowerCase() !== args.city.toLowerCase())
          return fail('clarify');
        if (city && !/^[\p{L} .-]{1,48}$/u.test(city)) return fail('denied');
        const allowUsed =
          cursor?.allowUsed ??
          candidate?.query.allowUsed ??
          (args.allowUsed === true &&
            /(?:^|\s)(?:б\/у|бу|подержан\p{L}*)(?!\p{L})/iu.test(own) &&
            !/(?:без|кроме|не|исключи)\s+(?:б\/у|бу|подержан)|(?:б\/у|бу|подержан\p{L}*)\s+не/iu.test(
              own,
            ));
        const delta = /(?:добав\p{L}*|еще|плюс|\+)\s*(?:еще\s+)?(пять|\d+)\s*(тыс|к)?/iu.exec(own);
        const priorBudget = prior?.selection.budget ?? cursor?.budget ?? candidate?.query.budget;
        const budget =
          priceLimit(own) ??
          (priorBudget && delta
            ? priorBudget + (delta[1] === 'пять' ? 5 : Number(delta[1])) * (delta[2] ? 1000 : 1)
            : (priorBudget ?? (typeof args.budget === 'number' ? args.budget : undefined)));
        if (
          (cursor || candidate) &&
          ((args.budget !== undefined && args.budget !== budget) ||
            (args.allowUsed !== undefined && args.allowUsed !== allowUsed))
        )
          return fail('denied');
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
            (restricted &&
              link.marketplace !== restricted &&
              (name !== 'product_compare' ||
                candidate ||
                numeric ||
                priorItem ||
                /(?:^|\s)только(?=\s|$)/iu.test(own)))
          )
            return fail('denied');
          const details = await options.session.productPage(target, {
            ...(priorItem && { previousCard: priorItem.url }),
            history: args.history === true,
          });
          if (!options.current()) return fail('denied');
          if (!details) return fail('unavailable');
          const { offer, text } = details;
          if (
            (city && offer.city?.toLowerCase() !== city.toLowerCase()) ||
            (offer.condition === 'уценка или б/у' &&
              !allowUsed &&
              priorItem?.condition !== offer.condition) ||
            (candidate &&
              budget !== undefined &&
              (offer.price === undefined || offer.price > budget))
          )
            return fail('unavailable');
          if (
            priorItem &&
            ((priorItem.seller && priorItem.seller !== offer.seller) ||
              priorItem.sku !== offer.sku ||
              priorItem.offerId !== offer.offerId ||
              (city && offer.city && city.toLowerCase() !== offer.city.toLowerCase()) ||
              !sameProduct(priorItem, offer))
          )
            return fail('unavailable');
          if (name !== 'product_compare' || numeric) {
            const result = {
              offer,
              url: offer.url,
              title: offer.title,
              excerpt:
                name === 'product_reviews' ? reviewSummary(details.reviews) : text.slice(0, 210),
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
          cursor?.query ??
          prior?.selection.query ??
          (typeof args.query === 'string' ? productQuery(args.query, own) : '');
        if (!query) return fail('clarify');
        if (query.length + (city?.length ?? 0) > 259) return fail('denied');
        const input: SearchQuery = {
          kind: 'product',
          query,
          ...(restricted && { marketplace: restricted }),
          ...(city && { city }),
          ...(budget && { budget }),
          ...(allowUsed && { allowUsed }),
          ...(typeof args.next === 'string' && { continuation: args.next }),
        };
        const result = await options.session.search(input, undefined, models);
        if (!options.current() || result.status === 'denied' || result.status === 'cancelled')
          return fail('denied');
        const product = result.round?.product ?? productEvidence();
        const missing = product.pages
          .filter((page) => page.state !== 'ok')
          .map((page) => page.marketplace + ':' + page.state);
        const chosen = result.found.slice(0, 3);
        remember(chosen, { ...criteria, query });
        return options.result(chosen, result.status, fits, missing, product);
      },
    };
  }
  return {
    direct: tool('product_details'),
    tools: (Object.keys(operations) as (keyof typeof operations)[]).map(tool),
    remember,
    receipt,
    explicitMarket,
  };
}
