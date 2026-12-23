import {
  filterSearchPersonalData,
  hasPathSecret,
  hasSearchContact,
  hasSearchSecret,
} from './search-policy';
import { newsItems } from './news';
import type { RequestPrivacy } from './request-privacy';
import type { FoundPresentationImage } from '../contracts/presentation-image';
import { chooseImage, findPublicImage, type ImageChoice, type WebImageCandidate } from './image';
import { productLink, sameProduct, type ProductOffer } from './products';
import type { ProductEvidence } from './product-evidence';
import { marketSession } from './marketplaces/session';
import type { MarketDiscovery } from './marketplaces/types';
import { cleanText, openPublicPage, pageExcerpt } from './public-page';
import { abortable, publicResources, publicUrl } from './public-resource';
import { networkTime } from './network-time';
import {
  marketplaceDomains,
  marketplaces,
  searchProviders,
  type Marketplace,
  type SearchCandidate,
  type SearchProvider,
  type SearchProviderName as Provider,
  type SearchQuery,
} from './types';

export interface VerifiedCandidate extends SearchCandidate {
  readonly truncated?: boolean;
  readonly offer?: ProductOffer;
  readonly photo?: FoundPresentationImage;
  readonly width?: number;
  readonly height?: number;
}

type AttemptOutcome =
  | 'ok'
  | 'empty'
  | 'quota'
  | 'timeout'
  | 'unavailable'
  | 'limit'
  | 'cancelled'
  | 'selection_unavailable';
type SearchAttempt = {
  outcome: AttemptOutcome;
  found: VerifiedCandidate[];
};
export type SearchStatus = Exclude<AttemptOutcome, 'quota'> | 'partial' | 'denied';

type SelectedModel = Pick<ProductOffer, 'title' | 'variant' | 'condition'>;
interface SearchRound {
  readonly product?: ProductEvidence;
  readonly models?: readonly SelectedModel[];
  readonly query: SearchQuery;
  readonly first?: Provider;
  readonly marketStatus?: SearchStatus;
  reserveUsed: boolean;
  readonly attempts: Partial<Record<Provider, AttemptOutcome | 'mentioned'>>;
  readonly pending: Map<Provider, Promise<VerifiedCandidate[]>>;
  readonly found: VerifiedCandidate[];
}

export function roundStatus(round: SearchRound): SearchStatus {
  if (round.marketStatus) return round.marketStatus;
  const values = Object.values(round.attempts);
  if (values.includes('cancelled')) return 'cancelled';
  if (values.includes('ok')) return 'ok';
  if (values.includes('limit')) return 'limit';
  if (values.includes('selection_unavailable')) return 'selection_unavailable';
  if (values.length && values.every((value) => value === 'timeout')) return 'timeout';
  if (values.every((value) => value === 'empty')) return 'empty';
  return values.includes('empty') ? 'partial' : 'unavailable';
}

export type WebSearch = ReturnType<typeof webSearch>;

export function marketplaceAt(value: string) {
  const url = publicUrl(value);
  return url && marketplaces.find((store) => hostMatches(url, marketplaceDomains[store]));
}
function hostMatches(url: URL, domain: string) {
  return url.hostname === domain || url.hostname.endsWith('.' + domain);
}

// Карточки проходят отдельную проверку товара. Перенаправление не даёт права сменить магазин.
function pageAllowed(value: string, approved?: Marketplace) {
  const store = marketplaceAt(value);
  return store === approved && (!store || (store !== 'avito' && !productLink(value)));
}

/** Внешнему сервису нельзя отдавать личные и подписанные ссылки даже после перехода. */
export function articleUrl(value: string) {
  const url = publicUrl(value);
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.search ||
    /(?:^|\.)(?:vk\.com|vk\.ru|vk\.cc|userapi\.com|t\.me)$/iu.test(url.hostname)
  )
    return;
  try {
    const path = decodeURIComponent(url.pathname);
    if (hasPathSecret(path) || (filterSearchPersonalData && /\d{10}/u.test(path))) return;
    if (
      /[?@#=]|(?:^|\/)(?:login|auth|private|account|token|invite|oauth|reset|session)(?:$|\/)|[a-z0-9_-]{48,}/iu.test(
        path,
      )
    )
      return;
  } catch {
    return;
  }
  return url.href;
}

export function safeSearchText(text: string) {
  return (
    !hasSearchSecret(text) &&
    (!filterSearchPersonalData || !hasSearchContact(text)) &&
    !/https?:|www\.|data:|(?:vk\.(?:com|ru|cc)|userapi\.com|t\.me)\//iu.test(text)
  );
}

function unsafeQuery(query: SearchQuery) {
  return !safeSearchText(query.query) || (query.city !== undefined && !safeSearchText(query.city));
}

function coercedQuery(query: SearchQuery): SearchQuery | undefined {
  const brief = cleanText(query.query, 260);
  if (
    !brief ||
    [query.country, query.language].some(
      (value) => value !== undefined && !/^[a-z]{2}$/u.test(value),
    ) ||
    unsafeQuery(query)
  )
    return;
  return { ...query, query: brief };
}

export function webSearch(options: {
  readonly market?: MarketDiscovery;
  readonly serper?: SearchProvider;
  readonly tavily?: SearchProvider;
  readonly read?: ReturnType<typeof publicResources>;
  readonly research?: ReturnType<typeof import('./tavily').tavilyResearch>;
  readonly extract?: ReturnType<typeof import('./tavily').tavilyExtract>;
  readonly observe?: (
    provider: 'serper' | 'tavily',
    outcome: 'ok' | 'empty' | 'quota' | 'unavailable',
    durationMs: number,
    mode: SearchQuery['kind'],
    depth: 'basic' | 'advanced' | undefined,
  ) => void;
}) {
  const read = options.read ?? publicResources();
  const providers = searchProviders.filter((name) => !!options[name]);
  return (
    signal: AbortSignal,
    current: () => boolean,
    choose?: ImageChoice,
    observe?: import('../contracts/media-activity').ObserveMedia,
    privacy?: RequestPrivacy,
    reserveOperation?: (
      provider: Provider,
      key: string,
    ) => ((units: number) => boolean) | undefined,
  ) => {
    const permitted = (q: SearchQuery) =>
      !privacy ||
      (privacy.allows(q.query, q.kind === 'product') &&
        (!q.city || privacy.allows(q.city)) &&
        (!privacy.photo || privacy.photo.permits(q)));
    const network = networkTime(signal);
    const sessionSignal = network.signal;
    const rounds = new Map<string, SearchRound>();
    let researchCreated = false;
    const research = options.research;
    const researchPort = research && {
      limits: research.limits,
      allows: (query: string) => !privacy || privacy.allows(query),
      available: () => !stopped() && !researchCreated,
      async call(input: { query: string } | { id: string }) {
        const create = 'query' in input;
        if (
          stopped() ||
          (create &&
            (researchCreated ||
              !coercedQuery({ kind: 'facts', query: input.query }) ||
              privacy?.allows(input.query) === false))
        )
          return 'unavailable' as const;
        if (create) researchCreated = true;
        const started = performance.now();
        const deadline = AbortSignal.any([sessionSignal, AbortSignal.timeout(8500)]);
        const outcome = await network
          .run(deadline, () => research.call(input, deadline))
          .catch(() => 'timeout' as const);
        observe?.({
          operation: create ? 'research_create' : 'research_status',
          outcome:
            typeof outcome === 'string'
              ? outcome === 'unavailable'
                ? 'unknown'
                : outcome
              : outcome.status === 'failed'
                ? 'failed'
                : 'ok',
          durationMs: Math.floor(performance.now() - started),
        });
        return outcome;
      },
    };
    const calls = new Map<string, Promise<SearchAttempt>>();
    const stopped = () =>
      signal.aborted || !current()
        ? ('cancelled' as const)
        : network.expired()
          ? ('limit' as const)
          : undefined;
    const active = () => !stopped();
    const limitedRead: typeof read = (url, args) => checkedRead(url, args);
    async function checkedRead(
      url: string,
      args: Parameters<typeof read>[1],
      route?: 'product' | Marketplace,
      previousCard?: string,
      discoveredOzon?: string,
    ): ReturnType<typeof read> {
      if (network.expired() || args.signal.aborted) return { kind: 'limit' };
      if (
        !active() ||
        (route !== 'product' && !pageAllowed(url, route)) ||
        privacy?.url(url, previousCard, discoveredOzon) === false
      )
        return { kind: 'denied' };
      const started = performance.now();
      const deadline = AbortSignal.any([args.signal, sessionSignal]);
      const result: Awaited<ReturnType<typeof read>> = await network
        .run(deadline, () =>
          read(url, {
            ...args,
            signal: deadline,
            current: active,
            redirect: (next) => {
              if (
                !active() ||
                (route !== 'product' && !pageAllowed(next.href, route)) ||
                privacy?.url(next.href, previousCard, discoveredOzon) === false ||
                args.redirect?.(next) === false
              )
                return false;
              observe?.({ operation: 'page', outcome: 'started' });
              return true;
            },
          }),
        )
        .catch(() =>
          deadline.reason?.name === 'TimeoutError'
            ? { kind: 'limit' as const, reason: 'timeout' as const }
            : { kind: deadline.aborted ? ('limit' as const) : ('unavailable' as const) },
        );
      observe?.({
        operation: 'page',
        outcome:
          result.kind === 'ok'
            ? 'ok'
            : (result.reason ?? (result.kind === 'unavailable' ? 'failed' : result.kind)),
        durationMs: Math.floor(performance.now() - started),
      });
      if (network.expired()) return { kind: 'limit' };
      if (
        !active() ||
        (discoveredOzon &&
          (privacy?.url(url, undefined, discoveredOzon) === false ||
            (result.kind === 'ok' &&
              privacy?.url(result.url, undefined, discoveredOzon) === false)))
      )
        return { kind: 'denied' };
      return result;
    }
    type Extraction =
      | { kind: 'ok'; url: string; title: string; text: string }
      | { kind: 'denied' | 'unavailable' | 'timeout' | 'cancelled' | 'limit' };
    const extracted = new Map<string, Promise<Extraction>>();
    async function extract(url: string): Promise<Extraction> {
      const initial = articleUrl(url);
      const provider = options.extract;
      if (!provider || !initial || !active()) return { kind: 'denied' as const };
      const page = await openPublicPage(
        limitedRead,
        initial,
        sessionSignal,
        (u) => !!articleUrl(u.href),
      );
      if (
        !active() ||
        page.kind !== 'ok' ||
        !articleUrl(page.url) ||
        privacy?.url(page.url) === false ||
        !/^(?:text\/|application\/xhtml)/iu.test(page.type)
      )
        return { kind: 'denied' as const };
      const started = performance.now();
      const result = await network
        .run(sessionSignal, () => provider(page.url, sessionSignal))
        .catch(() => ({ kind: 'timeout' as const }));
      observe?.({
        operation: 'extract',
        outcome: result.kind === 'unavailable' ? 'failed' : result.kind,
        durationMs: Math.floor(performance.now() - started),
      });
      const blocked = stopped();
      if (blocked) return { kind: blocked };
      if (result.kind !== 'ok')
        return { kind: result.kind === 'quota' ? 'unavailable' : result.kind };
      return { kind: 'ok' as const, url: page.url, title: page.title, text: result.text };
    }
    // Внутри одного задания можно дочитать уже проверенную страницу по ref.
    // Закрытая область Extract и карточки товаров проверяются своим путём.
    const verifiedPages = new Map<string, { url: string; title: string; text: string }>();
    function passage(page: { url: string; title: string; text: string }, query: string) {
      const text = pageExcerpt(page.text, query);
      return {
        kind: 'ok' as const,
        url: page.url,
        title: page.title,
        text,
        ...(page.text.length > text.length && { truncated: true }),
      };
    }
    const opening = new Map<string, ReturnType<typeof openPublicPage>>();
    const open = async (url: string, query = '', article = false, approved?: Marketplace) => {
      if (network.expired()) return { kind: 'limit' as const };
      if (!active() || !pageAllowed(url, approved) || privacy?.url(url) === false)
        return { kind: 'denied' as const };
      const cached = !article && verifiedPages.get(url);
      if (cached) return passage(cached, query);
      // Для отчёта нужны дополнительные проверки входа и всех переходов.
      const key = (article ? 'article:' : 'page:') + url;
      const pending =
        opening.get(key) ??
        openPublicPage(
          (target, args) => checkedRead(target, args, approved),
          url,
          sessionSignal,
          article ? (next) => !!articleUrl(next.href) : undefined,
        );
      opening.set(key, pending);
      const page = await pending;
      if (page.kind !== 'ok') return page;
      if (!active() || privacy?.url(page.url) === false) return { kind: 'denied' as const };
      return passage(page, query);
    };
    const markets = marketSession({
      market: options.market,
      network,
      active,
      privacy,
      observe,
      read: (previousCard, discoveredOzon) => (url, args) =>
        checkedRead(url, args, 'product', previousCard, discoveredOzon),
    });
    async function verify(
      query: SearchQuery,
      candidate: SearchCandidate,
      signal: AbortSignal,
      provider: Provider,
    ): Promise<VerifiedCandidate | 'unavailable' | undefined> {
      if (query.kind === 'image') return findPublicImage(limitedRead, candidate, signal, active);
      const original = publicUrl(candidate.url);
      const domain = query.marketplace && marketplaceDomains[query.marketplace];
      if (!original || (domain && !hostMatches(original, domain))) return;
      if (
        query.kind === 'places' &&
        provider === 'serper' &&
        candidate.address &&
        original.origin === 'https://www.google.com' &&
        original.pathname === '/maps/search/'
      ) {
        return {
          url: original.href,
          title: cleanText(candidate.title, 120),
          excerpt: cleanText(candidate.address, 320),
          address: cleanText(candidate.address, 320),
          ...(candidate.latitude !== undefined &&
            candidate.longitude !== undefined &&
            Math.abs(candidate.latitude) <= 90 &&
            Math.abs(candidate.longitude) <= 180 && {
              latitude: candidate.latitude,
              longitude: candidate.longitude,
            }),
        };
      }
      const page = await openPublicPage(limitedRead, original.href, signal);
      if (!active() || page.kind !== 'ok') return;
      const url = new URL(page.url);
      if (domain && !hostMatches(url, domain)) return;
      if (query.kind === 'pdf' && !/^application\/pdf(?:;|$)/u.test(page.type)) return;
      if (query.kind === 'audio' && !page.audio && !page.type.startsWith('audio/')) return;
      if (query.kind === 'video' && !page.video && !page.type.startsWith('video/')) return;
      const length = provider === 'tavily' ? (query.depth === 'advanced' ? 1000 : 620) : 260;
      const excerpt =
        pageExcerpt(page.text, query.query, length) || cleanText(candidate.excerpt, length);
      const title = page.title || cleanText(candidate.title, 100);
      if (['facts', 'news', 'places'].includes(query.kind)) {
        if (!excerpt) return;
        if (page.text) verifiedPages.set(url.href, { url: url.href, title, text: page.text });
      }
      return {
        url: url.href,
        title,
        excerpt,
        ...(page.text.length > excerpt.length && { truncated: true }),
        ...(candidate.published && { published: cleanText(candidate.published, 80) }),
        ...(query.kind === 'news' && {
          ...(page.publication && {
            published: cleanText(page.publication, 80),
            dateSource: 'page' as const,
          }),
          ...(page.modified && { modified: cleanText(page.modified, 80) }),
          ...(page.eventTime && { eventTime: cleanText(page.eventTime, 80) }),
          ...(page.newsLocation && { newsLocation: cleanText(page.newsLocation, 100) }),
        }),
        ...(query.includeAnswer &&
          candidate.providerAnswer && { providerAnswer: cleanText(candidate.providerAnswer, 650) }),
      };
    }
    async function attempt(
      provider: Provider,
      query: SearchQuery,
      key: string,
    ): Promise<SearchAttempt> {
      const blocked = stopped();
      if (blocked) return { outcome: blocked, found: [] };
      const started = performance.now();
      let result: Awaited<ReturnType<SearchProvider>>;
      const search = options[provider];
      if (!search || !permitted(query)) return { outcome: 'unavailable', found: [] };
      if (privacy?.photo && (!(await privacy.photo.verify()) || !active() || !permitted(query)))
        return { outcome: 'cancelled', found: [] };
      let settle: ((units: number) => boolean) | undefined;
      try {
        settle = reserveOperation?.(provider, key);
        if (reserveOperation && !settle) return { outcome: 'limit', found: [] };
      } catch {
        return { outcome: 'limit', found: [] };
      }
      try {
        const outbound = privacy?.photo
          ? {
              query: query.query,
              kind: query.kind,
              ...(query.marketplace && { marketplace: query.marketplace }),
            }
          : query;
        // Ожидание поисковика не расходует время проверки найденных страниц.
        sessionSignal.throwIfAborted();
        result = await abortable(search(outbound, sessionSignal), sessionSignal);
      } catch (error) {
        result =
          sessionSignal.reason?.name === 'TimeoutError' ||
          (error instanceof Error && error.name === 'TimeoutError')
            ? 'timeout'
            : 'unavailable';
      }
      // Обрыв сохраняет неизвестный расход. Ошибка самой записи закрывает
      // и результат, и автоматическое обращение ко второму поставщику.
      if (settle && (typeof result !== 'string' || result === 'quota')) {
        const units =
          result === 'quota' ? 0 : provider === 'tavily' && query.depth === 'advanced' ? 2 : 1;
        try {
          if (!settle(units)) return { outcome: 'limit', found: [] };
        } catch {
          return { outcome: 'limit', found: [] };
        }
      }
      const providerMs = Math.max(0, Math.floor(performance.now() - started));
      options.observe?.(
        provider,
        result === 'timeout'
          ? 'unavailable'
          : typeof result === 'string'
            ? result
            : result.length
              ? 'ok'
              : 'empty',
        providerMs,
        query.kind,
        provider === 'tavily' ? (query.depth ?? 'basic') : undefined,
      );
      const found: VerifiedCandidate[] = [];
      let exhausted = false;
      let inaccessible = false;
      if (typeof result !== 'string') {
        const verification = AbortSignal.any([sessionSignal, AbortSignal.timeout(6000)]);
        const seen = new Set<string>();
        for (const item of result.slice(0, 6)) {
          if (!active() || verification.aborted) {
            exhausted = true;
            break;
          }
          if (!['news', 'image', 'product'].includes(query.kind) && found.length === 3) break;
          const key = item.imageUrl || item.url;
          if (seen.has(key)) continue;
          seen.add(key);
          const candidate = await verify(query, item, verification, provider);
          if (candidate === 'unavailable') {
            inaccessible = true;
            continue;
          }
          if (
            candidate &&
            !found.some((entry) =>
              candidate.photo
                ? entry.imageUrl === candidate.imageUrl ||
                  entry.photo?.base64 === candidate.photo.base64
                : entry.url === candidate.url,
            )
          )
            found.push(candidate);
        }
        if (query.kind === 'news') found.splice(0, found.length, ...newsItems(found));
        exhausted ||= verification.aborted;
      }
      let selection: AttemptOutcome | undefined;
      if (query.kind === 'image' && found.length && active()) {
        const images = found.filter(
          (item): item is WebImageCandidate =>
            !!item.photo && !!item.imageUrl && !!item.width && !!item.height,
        );
        try {
          const selected = await chooseImage(query.query, images, choose, sessionSignal);
          found.length = 0;
          if (typeof selected === 'string') selection = selected;
          else if (selected) found.push(selected);
        } catch {
          found.length = 0;
          selection = 'selection_unavailable';
        }
      }
      const outcome = !active()
        ? (stopped() ?? 'cancelled')
        : (selection ??
          (found.length
            ? 'ok'
            : exhausted
              ? 'limit'
              : inaccessible
                ? 'unavailable'
                : typeof result === 'string'
                  ? result
                  : 'empty'));
      observe?.({
        operation: provider,
        source: query.kind,
        outcome:
          outcome === 'ok'
            ? 'ok'
            : outcome === 'quota'
              ? 'quota'
              : outcome === 'empty'
                ? typeof result !== 'string' && result.length
                  ? 'unusable'
                  : 'empty'
                : outcome === 'cancelled' || outcome === 'timeout' || outcome === 'limit'
                  ? outcome
                  : 'failed',
        durationMs: providerMs,
      });
      return {
        outcome,
        found: outcome === 'ok' ? found : [],
      };
    }
    function attemptOnce(provider: Provider, round: SearchRound) {
      const pending = round.pending.get(provider);
      if (pending) return pending;
      const q = round.query;
      const key = JSON.stringify([
        provider,
        q.query.toLowerCase(),
        q.kind,
        q.marketplace,
        q.city,
        q.budget,
        provider === 'tavily'
          ? [q.depth ?? 'basic', !!q.includeAnswer]
          : [q.country ?? 'ru', q.language ?? 'ru'],
      ]);
      const call = calls.get(key) ?? attempt(provider, q, key);
      calls.set(key, call);
      const result = call.then(({ outcome, found }) => {
        const matching = round.models
          ? found.filter(
              (item) =>
                item.offer && round.models!.some((model) => sameProduct(model, item.offer!)),
            )
          : found;
        round.attempts[provider] = outcome === 'ok' && !matching.length ? 'empty' : outcome;
        round.found.push(
          ...matching.filter((item) => !round.found.some((known) => known.url === item.url)),
        );
        return matching;
      });
      round.pending.set(provider, result);
      return result;
    }
    async function reserve(round: SearchRound) {
      if (
        round.reserveUsed ||
        (round.query.kind === 'image' && roundStatus(round) === 'ok') ||
        ['cancelled', 'limit', 'selection_unavailable'].includes(roundStatus(round))
      )
        return [];
      round.reserveUsed = true;
      const other = providers.find((name) => name !== round.first);
      return other ? attemptOnce(other, round) : [];
    }
    return {
      providers,
      canShowOzon: (url: string) =>
        current() && !signal.aborted && privacy?.url(url, undefined, url) !== false,
      async search(query: SearchQuery, preferred?: Provider, models?: readonly SelectedModel[]) {
        const blocked = stopped();
        if (blocked) return { round: undefined, found: [], status: blocked };
        const input = coercedQuery(query);
        if (!input || !permitted(input)) {
          const sensitive = input !== undefined || unsafeQuery(query);
          return {
            round: undefined,
            found: [],
            status: 'denied' as const,
            searchIssue: sensitive ? ('private_data' as const) : ('schema' as const),
          };
        }
        if (query.kind === 'product') {
          if (!options.market) return { round: undefined, found: [], status: 'denied' as const };
          const result = await markets.search(input, models);
          const round: SearchRound = {
            query: input,
            reserveUsed: true,
            attempts: {},
            pending: new Map(),
            found: result.found,
            product: result.product,
            marketStatus: result.status,
          };
          return { round, found: result.found, status: result.status };
        }
        const first = preferred ?? providers[0];
        if (input.marketplace || !first || !options[first])
          return {
            round: undefined,
            found: [],
            status: 'denied' as const,
          };
        const key = JSON.stringify([
          input.query.toLowerCase(),
          input.kind,
          input.marketplace,
          input.city,
          input.budget,
          input.depth ?? 'basic',
          !!input.includeAnswer,
          input.country ?? 'ru',
          input.language ?? 'ru',
          models?.map(({ title, variant, condition }) => [title, variant, condition]),
        ]);
        let round = rounds.get(key);
        if (!round) {
          round = {
            query: input,
            ...(models && { models }),
            first,
            reserveUsed: false,
            attempts: {},
            pending: new Map(),
            found: [],
          };
          rounds.set(key, round);
          observe?.({ operation: 'search', source: input.kind, outcome: 'started' });
        }
        const primary = input.kind === 'image' || !preferred ? (round.first ?? first) : first;
        const initial = await attemptOnce(primary, round);
        if (primary !== round.first) round.reserveUsed = true;
        if (!initial.length) await reserve(round);
        await Promise.all(round.pending.values());
        return { round, found: round.found, status: roundStatus(round) };
      },
      reserve,
      stopped,
      productPage: markets.productPage,
      marketCandidate: markets.candidate,
      marketContinuation: markets.continuation,
      marketsEnabled: !!options.market,
      research: researchPort,
      extract: options.extract
        ? async (url: string, query: string) => {
            const blocked = stopped();
            if (blocked) return { kind: blocked };
            if (privacy?.url(url) === false) return { kind: 'denied' as const };
            const pending = extracted.get(url) ?? extract(url);
            extracted.set(url, pending);
            const result = await pending;
            if (result.kind !== 'ok') return result;
            if (!active() || privacy?.url(result.url) === false) return { kind: 'denied' as const };
            return { ...result, text: pageExcerpt(result.text, query) };
          }
        : undefined,
      open,
      previouslyRead(url: string, query: string) {
        if (!active() || privacy?.url(url) === false) return;
        const page = verifiedPages.get(url);
        if (!page) return;
        return passage(page, query);
      },
      async openImage(url: string) {
        if (!active()) return;
        const image = await findPublicImage(
          limitedRead,
          { url, title: '', excerpt: '' },
          sessionSignal,
        );
        return active() ? image : undefined;
      },
    };
  };
}
