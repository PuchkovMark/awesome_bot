import { newsItems } from './news';
import type { RequestPrivacy } from './request-privacy';
import type { FoundPresentationImage } from '../contracts/presentation-image';
import { chooseImage, findPublicImage, type ImageChoice, type WebImageCandidate } from './image';
import { productLink, readOffer, sameProduct, selectProducts, type ProductOffer } from './products';
import { cleanText, openPublicPage, pageExcerpt } from './public-page';
import { abortable, publicResources, publicUrl } from './public-resource';
import {
  marketplaceDomains,
  searchProviders,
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
type SearchAttempt = { outcome: AttemptOutcome; found: VerifiedCandidate[] };
export type SearchStatus = Exclude<AttemptOutcome, 'quota'> | 'partial' | 'denied';

type SelectedModel = Pick<ProductOffer, 'title' | 'variant' | 'condition'>;
interface SearchRound {
  readonly models?: readonly SelectedModel[];
  readonly query: SearchQuery;
  readonly first: Provider;
  reserveUsed: boolean;
  readonly attempts: Partial<Record<Provider, AttemptOutcome>>;
  readonly pending: Map<Provider, Promise<VerifiedCandidate[]>>;
  readonly found: VerifiedCandidate[];
}

export function roundStatus(round: SearchRound): SearchStatus {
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

function hostMatches(url: URL, domain: string) {
  return url.hostname === domain || url.hostname.endsWith('.' + domain);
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
    if (
      /[?@#=]|(?:^|\/)(?:login|auth|private|account|token|invite|oauth|reset|session)(?:$|\/)|[a-z0-9_-]{48,}|\d{10}/iu.test(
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
  return !/https?:|www\.|data:|ref_|photo-?\d+_|(?:vk\.(?:com|ru|cc)|userapi\.com|t\.me)\/|[\w.+-]+@[\w.-]+\.\w{2,}|(?:\+?\d[\s().-]*){10,}|\[(?:id|club)\d+\||(?:^|\s)(?:vk:|id\d{5,}|sk[-_]|tvly-|bearer\s)|(?:token|password|secret|ключ|пароль|токен)\s*[:=]|[A-Za-z0-9_=-]{36,}|(?:улица|ул\.|дом)\s+[^,]{1,40},?\s+(?:д\.\s*)?\d/iu.test(
    text,
  );
}

function coercedQuery(query: SearchQuery): SearchQuery | undefined {
  const brief = cleanText(query.query, 260);
  if (
    [query.country, query.language].some(
      (value) => value !== undefined && !/^[a-z]{2}$/u.test(value),
    )
  )
    return;
  if (
    !brief ||
    !safeSearchText(query.query) ||
    (query.city !== undefined && !safeSearchText(query.city))
  )
    return;
  return { ...query, query: brief };
}

export function webSearch(options: {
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
  ) => {
    const permitted = (q: SearchQuery) =>
      !privacy || (privacy.allows(q.query) && (!q.city || privacy.allows(q.city)));
    let budget: AbortSignal | undefined;
    const sessionSignal = () => (budget ??= AbortSignal.any([signal, AbortSignal.timeout(28_000)]));
    let reads = 0;
    const rounds = new Map<string, SearchRound>();
    let researchCreated = false;
    const research = options.research;
    const researchPort = research && {
      limits: research.limits,
      allows: (query: string) => !privacy || privacy.allows(query),
      available: () => !stopped() && rounds.size < 6 && !researchCreated,
      async call(input: { query: string } | { id: string }) {
        const create = 'query' in input;
        if (
          stopped() ||
          (create &&
            (researchCreated ||
              rounds.size >= 6 ||
              !coercedQuery({ kind: 'facts', query: input.query }) ||
              privacy?.allows(input.query) === false))
        )
          return 'unavailable' as const;
        if (create) researchCreated = true;
        reads++;
        const started = performance.now();
        const deadline = AbortSignal.any([sessionSignal(), AbortSignal.timeout(8500)]);
        const outcome = await abortable(research.call(input, deadline), deadline).catch(
          () => 'timeout' as const,
        );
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
        : sessionSignal().aborted || reads >= 24
          ? ('limit' as const)
          : undefined;
    const active = () => !sessionSignal().aborted && current();
    const limitedRead: typeof read = async (url, args) => {
      if (!active() || reads >= 24) return { kind: 'limit' };
      if (privacy?.url(url) === false) return { kind: 'denied' };
      const started = performance.now();
      reads++;
      const result = await read(url, {
        ...args,
        signal: AbortSignal.any([args.signal, sessionSignal()]),
        current: active,
        redirect: (next) => {
          if (
            !active() ||
            reads >= 24 ||
            privacy?.url(next.href) === false ||
            args.redirect?.(next) === false
          )
            return false;
          reads++;
          observe?.({ operation: 'page', outcome: 'started' });
          return true;
        },
      });
      observe?.({
        operation: 'page',
        outcome: result.kind === 'unavailable' ? 'failed' : result.kind,
        durationMs: Math.floor(performance.now() - started),
      });
      return active() ? result : { kind: 'denied' };
    };
    type Extraction =
      | { kind: 'ok'; url: string; title: string; text: string }
      | { kind: 'denied' | 'unavailable' | 'timeout' | 'cancelled' | 'limit' };
    const extracted = new Map<string, Promise<Extraction>>();
    async function extract(url: string): Promise<Extraction> {
      const initial = articleUrl(url);
      if (!options.extract || !initial || !active()) return { kind: 'denied' as const };
      const page = await openPublicPage(
        limitedRead,
        initial,
        sessionSignal(),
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
      if (reads >= 24) return { kind: 'limit' as const };
      reads++;
      const started = performance.now();
      const result = await abortable(
        options.extract(page.url, sessionSignal()),
        sessionSignal(),
      ).catch(() => ({ kind: 'timeout' as const }));
      observe?.({
        operation: 'extract',
        outcome: result.kind === 'unavailable' ? 'failed' : result.kind,
        durationMs: Math.floor(performance.now() - started),
      });
      if (!active()) return { kind: 'cancelled' };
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
    const open = async (url: string, query = '', article = false) => {
      const page = await openPublicPage(
        limitedRead,
        url,
        sessionSignal(),
        article ? (next) => !!articleUrl(next.href) : undefined,
      );
      return page.kind === 'ok' ? passage(page, query) : page;
    };
    async function productPage(value: string, signal = sessionSignal()) {
      const original = productLink(value);
      if (!original || !active()) return;
      const appropriate = (url: URL) => {
        const link = productLink(url.href);
        return (
          link?.id === original.id &&
          link.marketplace === original.marketplace &&
          link.url === url.href &&
          new URL(link.url).search === new URL(original.url).search
        );
      };
      const page = await openPublicPage(limitedRead, original.url, signal, appropriate);
      if (
        !active() ||
        page.kind !== 'ok' ||
        !publicUrl(page.url) ||
        !appropriate(new URL(page.url))
      )
        return;
      const offer = readOffer(page.url, page.title, page.text);
      if (offer) return { offer, text: page.text };
    }
    async function verify(
      query: SearchQuery,
      candidate: SearchCandidate,
      signal: AbortSignal,
      provider: Provider,
    ): Promise<VerifiedCandidate | 'unavailable' | undefined> {
      if (query.kind === 'product') {
        const link = productLink(candidate.url);
        if (!link || (query.marketplace && link.marketplace !== query.marketplace)) return;
        const found = await productPage(link.url, signal);
        if (!found) return 'unavailable';
        const { offer, text } = found;
        if (query.city && offer.city && query.city.toLowerCase() !== offer.city.toLowerCase())
          return;
        return {
          offer,
          url: offer.url,
          title: offer.title,
          excerpt: pageExcerpt(text, query.query, 220),
        };
      }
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
    async function attempt(provider: Provider, query: SearchQuery): Promise<SearchAttempt> {
      const blocked = stopped();
      if (blocked) return { outcome: blocked, found: [] };
      const started = performance.now();
      const windowMs = provider === 'tavily' && query.depth === 'advanced' ? 12000 : 4800;
      const attemptSignal = AbortSignal.any([sessionSignal(), AbortSignal.timeout(windowMs)]);
      let result: Awaited<ReturnType<SearchProvider>>;
      try {
        const search = options[provider];
        if (!search || !permitted(query)) return { outcome: 'unavailable', found: [] };
        result = await abortable(search(query, attemptSignal), attemptSignal);
      } catch (error) {
        result =
          attemptSignal.reason?.name === 'TimeoutError' ||
          (error instanceof Error && error.name === 'TimeoutError')
            ? 'timeout'
            : 'unavailable';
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
        const verification = AbortSignal.any([sessionSignal(), AbortSignal.timeout(6000)]);
        const seen = new Set<string>();
        for (const item of result.slice(0, query.kind === 'product' ? 12 : 6)) {
          if (!active() || verification.aborted || reads >= 24) {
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
        if (query.kind === 'product') {
          const offers = found.flatMap((c) => (c.offer ? [c.offer] : []));
          // Точную модель из предыдущего выбора сопоставляем локально, после общего кэша.
          const selected = selectProducts(query.query, offers, query.budget, offers.length);
          const chosen = selected.map((offer) => found.find((c) => c.offer === offer)!);
          found.splice(0, found.length, ...chosen);
        }
        exhausted ||= verification.aborted;
      }
      let selection: AttemptOutcome | undefined;
      if (query.kind === 'image' && found.length && active()) {
        const images = found.filter(
          (item): item is WebImageCandidate =>
            !!item.photo && !!item.imageUrl && !!item.width && !!item.height,
        );
        try {
          const selected = await chooseImage(query.query, images, choose, sessionSignal());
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
      return { outcome, found: outcome === 'ok' ? found : [] };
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
      const call = calls.get(key) ?? attempt(provider, q);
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
        if (q.kind === 'product') {
          const offers = selectProducts(
            q.query,
            round.found.flatMap((c) => (c.offer ? [c.offer] : [])),
            q.budget,
          );
          const chosen = offers.map((offer) => round.found.find((c) => c.offer === offer)!);
          round.found.splice(0, round.found.length, ...chosen);
        }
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
      async search(query: SearchQuery, preferred?: Provider, models?: readonly SelectedModel[]) {
        const input = coercedQuery(query);
        const blocked = stopped();
        const first = preferred ?? providers[0];
        if (!input || !first || !options[first] || blocked || !permitted(input))
          return {
            round: undefined,
            found: [],
            status: blocked ?? ('denied' as const),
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
          if (rounds.size + Number(researchCreated) >= 6)
            return { round: undefined, found: [], status: 'limit' as const };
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
        const primary = input.kind === 'image' || !preferred ? round.first : first;
        const initial = await attemptOnce(primary, round);
        if (primary !== round.first) round.reserveUsed = true;
        if (!initial.length) await reserve(round);
        await Promise.all(round.pending.values());
        return { round, found: round.found, status: roundStatus(round) };
      },
      reserve,
      stopped,
      productPage,
      research: researchPort,
      extract: options.extract
        ? async (url: string, query: string) => {
            const pending = extracted.get(url) ?? extract(url);
            extracted.set(url, pending);
            const result = await pending;
            if (result.kind !== 'ok') return result;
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
          sessionSignal(),
        );
        return active() ? image : undefined;
      },
    };
  };
}
