import type { FoundPresentationImage } from '../contracts/presentation-image';
import { chooseImage, findPublicImage, type ImageChoice, type WebImageCandidate } from './image';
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

interface SearchRound {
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
    /(?:https?:|www\.|data:|ref_|photo-?\d+_|vk\.com\/|[\w.+-]+@[\w.-]+\.\w{2,}|(?:\+?\d[\s().-]*){10,})/iu.test(
      brief,
    )
  )
    return;
  return { ...query, query: brief };
}

export function webSearch(options: {
  readonly serper?: SearchProvider;
  readonly tavily?: SearchProvider;
  readonly read?: ReturnType<typeof publicResources>;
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
  ) => {
    let budget: AbortSignal | undefined;
    const sessionSignal = () => (budget ??= AbortSignal.any([signal, AbortSignal.timeout(28_000)]));
    let reads = 0;
    const rounds = new Map<string, SearchRound>();
    const calls = new Map<string, Promise<SearchAttempt>>();
    const stopped = () =>
      signal.aborted || !current()
        ? ('cancelled' as const)
        : sessionSignal().aborted || reads >= 24
          ? ('limit' as const)
          : undefined;
    const active = () => !sessionSignal().aborted && current();
    const limitedRead: typeof read = (url, args) =>
      active() && reads++ < 24
        ? read(url, { ...args, signal: AbortSignal.any([args.signal, sessionSignal()]) })
        : Promise.resolve({ kind: 'limit' });
    const open = async (url: string, query = '') => {
      const page = await openPublicPage(limitedRead, url, sessionSignal());
      observe?.({ operation: 'page', outcome: page.kind === 'ok' ? 'ok' : 'failed' });
      return page.kind === 'ok'
        ? {
            kind: 'ok' as const,
            url: page.url,
            title: page.title,
            text: pageExcerpt(page.text, query),
          }
        : page;
    };
    async function verify(
      query: SearchQuery,
      candidate: SearchCandidate,
      signal: AbortSignal,
      provider: Provider,
    ): Promise<VerifiedCandidate | undefined> {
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
        };
      }
      const page = await openPublicPage(limitedRead, original.href, signal);
      if (!active() || page.kind !== 'ok') return;
      const url = new URL(page.url);
      if (domain && !hostMatches(url, domain)) return;
      if (query.kind === 'pdf' && !/^application\/pdf(?:;|$)/u.test(page.type)) return;
      if (query.kind === 'audio' && !page.audio && !page.type.startsWith('audio/')) return;
      if (query.kind === 'video' && !page.video && !page.type.startsWith('video/')) return;
      if (
        query.kind === 'product' &&
        (!page.text || (domain && !/\/(?:product|catalog)\//u.test(url.pathname)))
      )
        return;
      const length = provider === 'tavily' ? (query.depth === 'advanced' ? 1000 : 620) : 260;
      const excerpt =
        pageExcerpt(page.text, query.query, length) || cleanText(candidate.excerpt, length);
      const title = page.title || cleanText(candidate.title, 100);
      if (['facts', 'news', 'places'].includes(query.kind) && !excerpt) return;
      return {
        url: url.href,
        title,
        excerpt,
        ...(candidate.published && { published: cleanText(candidate.published, 80) }),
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
        if (!search) return { outcome: 'unavailable', found: [] };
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
      if (typeof result !== 'string') {
        const verification = AbortSignal.any([sessionSignal(), AbortSignal.timeout(6000)]);
        const seen = new Set<string>();
        for (const item of result.slice(0, 6)) {
          if (!active() || verification.aborted || reads >= 24) {
            exhausted = true;
            break;
          }
          if (query.kind !== 'image' && found.length === 3) break;
          const key = item.imageUrl || item.url;
          if (seen.has(key)) continue;
          seen.add(key);
          const candidate = await verify(query, item, verification, provider);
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
        provider === 'tavily'
          ? [q.depth ?? 'basic', !!q.includeAnswer]
          : [q.country ?? 'ru', q.language ?? 'ru'],
      ]);
      const call = calls.get(key) ?? attempt(provider, q);
      calls.set(key, call);
      const result = call.then(({ outcome, found }) => {
        round.attempts[provider] = outcome;
        round.found.push(
          ...found.filter((item) => !round.found.some((known) => known.url === item.url)),
        );
        return found;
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
      async search(query: SearchQuery, preferred?: Provider) {
        const input = coercedQuery(query);
        const blocked = stopped();
        const first = preferred ?? providers[0];
        if (!input || !first || !options[first] || blocked)
          return {
            round: undefined,
            found: [],
            status: blocked ?? ('denied' as const),
          };
        const key = JSON.stringify([
          input.query.toLowerCase(),
          input.kind,
          input.marketplace,
          input.depth ?? 'basic',
          !!input.includeAnswer,
          input.country ?? 'ru',
          input.language ?? 'ru',
        ]);
        let round = rounds.get(key);
        if (!round) {
          if (rounds.size >= 6) return { round: undefined, found: [], status: 'limit' as const };
          round = {
            query: input,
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
      open,
      async openImage(url: string) {
        if (!active()) return;
        const image = await findPublicImage(
          limitedRead,
          { url, title: '', excerpt: '' },
          sessionSignal(),
        );
        observe?.({
          operation: 'page',
          source: 'image',
          outcome: active() && image ? 'ok' : 'failed',
        });
        return active() ? image : undefined;
      },
    };
  };
}
