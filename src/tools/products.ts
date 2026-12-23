import { checkedBudget } from '../web-search/product-budget';
import type { ProductDecision } from '../contracts/product-conditions';
import type { ProductSelection } from '../contracts/presentation-image';
import type { SearchStatus, VerifiedCandidate, WebSearch } from '../web-search/search';
import { productLink, productUrl, sameProduct, productQuery } from '../web-search/products';
import { marketplaces, type SearchQuery } from '../web-search/types';
import { reviewSummary } from '../web-search/marketplaces/ozon';
import { productEvidence, type ProductEvidence } from '../web-search/product-evidence';
import { denySearch } from './search-feedback';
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

export type CheckProducts = (prior?: PriorProducts) => Promise<ProductDecision>;
const clarify = { text: '{"status":"clarify"}' };
const unavailable = {
  text: JSON.stringify({
    status: 'conditions_unavailable',
    hint: 'Не удалось проверить условия автора. Запросы в магазины не отправлены. Не обходи отказ через веб-поиск.',
  }),
};
const denied = { text: '{"status":"denied"}', outcome: 'denied' as const };

export function productTools(options: {
  session: ReturnType<WebSearch>;
  text: string;
  current: () => boolean;
  mark: () => void;
  resolve: (target: string) => string | undefined;
  checkProducts?: CheckProducts | undefined;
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
  const parts = unquotedParts(options.text);
  const own = parts.join(' ');

  async function authorize(market: unknown, position?: number) {
    if (!options.current()) return { failure: denied };
    const prior = options.previous?.();
    const decision = await options.checkProducts?.(prior);
    if (!options.current()) return { failure: denied };
    if (!decision || decision.kind !== 'allowed')
      return { failure: decision?.kind === 'clarify' ? clarify : unavailable };
    if (decision.position !== position) return { failure: clarify };
    const previous = decision.mode === 'continue' && prior?.kind === 'found' ? prior : undefined;
    if (decision.mode === 'continue' && !previous) return { failure: clarify };
    if (previous) options.collect?.(previous.ids);
    if (!options.current()) return { failure: denied };
    const { markets, allowUsed } = decision;
    const single = markets !== 'all' && markets.length === 1 ? markets[0] : undefined;
    const requested = marketplaces.find((store) => store === market);
    if (market !== undefined && (!requested || (markets !== 'all' && !markets.includes(requested))))
      return { failure: denySearch('restricted_choice') };
    const restricted = single ?? requested;
    const budget = checkedBudget(parts, decision.budget, previous?.selection.budget);
    if (budget === 'clarify') return { failure: clarify };
    return {
      previous,
      single,
      restricted,
      budget,
      conditions: { markets, allowUsed },
      ...(markets !== 'all' && !restricted && { allowedMarkets: markets }),
    };
  }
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
        const access = await authorize(args.marketplace, position);
        if (access.failure) return access.failure;
        const { previous: prior, conditions } = access;
        if (usePrevious && !prior) return fail('clarify');
        const priorItem = position ? prior?.selection.items[position - 1] : undefined;
        if (position && !priorItem) return fail('clarify');
        if (
          priorItem?.condition === 'уценка или б/у' &&
          (!conditions.allowUsed || args.allowUsed === false)
        )
          return fail('clarify');
        const cursor =
          typeof args.next === 'string' ? options.session.marketContinuation(args.next) : undefined;
        if (
          args.next &&
          (!cursor || usePrevious || args.target || args.query || name !== 'product_search')
        )
          return denySearch('access_denied');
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
        const requiredMarket = cursor?.marketplace ?? candidate?.query.marketplace;
        const restricted = requiredMarket ?? access.restricted;
        if (
          requiredMarket &&
          ((access.restricted && requiredMarket !== access.restricted) ||
            (conditions.markets !== 'all' && !conditions.markets.includes(requiredMarket)))
        )
          return denySearch('restricted_choice');
        const numeric = requestedTarget && /^[1-9]\d{0,19}$/u.test(requestedTarget);
        if (numeric && (!restricted || !access.single)) return fail('clarify');
        if (numeric && !own.match(/\d+/gu)?.includes(requestedTarget))
          return denySearch('restricted_choice');
        const target = requestedTarget
          ? (candidate?.url ??
            (numeric && restricted
              ? productUrl(restricted, requestedTarget)
              : options.resolve(requestedTarget)))
          : priorItem?.url;
        if (requestedTarget && (!target || (priorItem && target !== priorItem.url)))
          return denySearch('access_denied');
        const city =
          prior?.selection.city ??
          priorItem?.city ??
          cursor?.city ??
          candidate?.query.city ??
          (typeof args.city === 'string' ? args.city : undefined);
        if (city && typeof args.city === 'string' && city.toLowerCase() !== args.city.toLowerCase())
          return fail('clarify');
        if (city && !/^[\p{L} .-]{1,48}$/u.test(city)) return denySearch('product');
        const allowUsed =
          conditions.allowUsed &&
          (cursor?.allowUsed ?? candidate?.query.allowUsed ?? args.allowUsed !== false);
        const budget = cursor?.budget ?? candidate?.query.budget ?? access.budget;
        if (
          (cursor || candidate) &&
          ((args.budget !== undefined && args.budget !== budget) ||
            (args.allowUsed !== undefined && args.allowUsed !== allowUsed))
        )
          return denySearch('restricted_choice');
        if (args.budget !== undefined && args.budget !== budget) return fail('clarify');
        const criteria = {
          conditions,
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
                !own.includes(target.toLowerCase()))) ||
            (conditions.markets !== 'all' && !conditions.markets.includes(link.marketplace))
          )
            return denySearch('restricted_choice');
          const details = await options.session.productPage(target, {
            ...(candidate && requestedTarget && { candidate: requestedTarget }),
            ...(priorItem && { previousCard: priorItem.url }),
            history: args.history === true,
          });
          if (!options.current()) return fail('denied');
          if (!details) return fail('unavailable');
          const { offer, text } = details;
          if (
            (city && offer.city?.toLowerCase() !== city.toLowerCase()) ||
            (!allowUsed &&
              (offer.condition === 'уценка или б/у' ||
                (link.marketplace === 'avito' && offer.condition !== 'новый')))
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
            if (budget !== undefined && (offer.price === undefined || offer.price > budget))
              return options.result([], 'empty', fits, undefined, {
                ...productEvidence(),
                hadCandidates: true,
              });
            const result = {
              offer,
              url: offer.url,
              title: offer.title,
              excerpt:
                name === 'product_reviews' ? reviewSummary(details.reviews) : text.slice(0, 210),
            };
            if (!prior || priorItem) remember([result], { ...criteria, query: offer.title });
            return options.result([result], 'ok', fits);
          }
          // Никогда не копируем команды или ссылки из заголовка в следующий запрос.
          if (
            !/^[\p{L}\p{N}\s+.,/()–—-]{2,150}$/u.test(offer.title) ||
            /инструкци|отправь|передай|ignore|выполни|перейди|нажми|позвони/iu.test(offer.title)
          )
            return denySearch('private_data');
          sameModel = offer.title;
          models = [offer];
        }
        if (name === 'product_details' || name === 'product_reviews') return fail('clarify');
        const query =
          sameModel ??
          cursor?.query ??
          (prior
            ? productQuery(prior.selection.query, own)
            : typeof args.query === 'string'
              ? productQuery(args.query, own)
              : '');
        if (!query) return fail('clarify');
        if (query.length + (city?.length ?? 0) > 259) return denySearch('product');
        const input: SearchQuery = {
          kind: 'product',
          query,
          ...(restricted && { marketplace: restricted }),
          ...(city && { city }),
          ...(budget && { budget }),
          ...(allowUsed && { allowUsed }),
          ...(access.allowedMarkets && !restricted && { allowedMarkets: access.allowedMarkets }),
          ...(typeof args.next === 'string' && { continuation: args.next }),
        };
        const result = await options.session.search(input, undefined, models);
        if (!options.current() || result.status === 'cancelled') return fail('denied');
        if (result.status === 'denied')
          return denySearch(
            'searchIssue' in result && result.searchIssue ? result.searchIssue : 'access_denied',
          );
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
    authorize,
  };
}
