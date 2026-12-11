import type { FoundPresentationImage } from '../contracts/presentation-image';
import { chooseImage, findPublicImage, type ImageChoice, type WebImageCandidate } from './image';
import { cleanText, openPublicPage, pageExcerpt } from './public-page';
import { abortable, publicResources, publicUrl } from './public-resource';
import {
  marketplaceDomains,
  type SearchCandidate,
  type SearchProvider,
  type SearchQuery,
} from './types';

export interface VerifiedCandidate extends SearchCandidate {
  readonly photo?: FoundPresentationImage;
  readonly width?: number;
  readonly height?: number;
}

type Provider = 'serper' | 'tavily';
type AttemptOutcome =
  'ok' | 'empty' | 'quota' | 'unavailable' | 'limit' | 'cancelled' | 'selection_unavailable';
export type SearchStatus = Exclude<AttemptOutcome, 'quota'> | 'partial' | 'denied';

interface SearchRound {
  readonly query: SearchQuery;
  reserveUsed: boolean;
  readonly attempts: Partial<Record<Provider, AttemptOutcome>>;
  readonly found: VerifiedCandidate[];
}

export function roundStatus(round: SearchRound): SearchStatus {
  const values = Object.values(round.attempts);
  if (values.includes('cancelled')) return 'cancelled';
  if (values.includes('ok')) return 'ok';
  if (values.includes('limit')) return 'limit';
  if (values.includes('selection_unavailable')) return 'selection_unavailable';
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
    !brief ||
    /(?:https?:|www\.|data:|ref_|photo-?\d+_|vk\.com\/|[\w.+-]+@[\w.-]+\.\w{2,}|(?:\+?\d[\s().-]*){10,})/iu.test(
      brief,
    )
  )
    return;
  return { ...query, query: brief };
}

export function webSearch(options: {
  readonly serper: SearchProvider;
  readonly tavily: SearchProvider;
  readonly read?: ReturnType<typeof publicResources>;
  readonly observe?: (
    provider: 'serper' | 'tavily',
    outcome: 'ok' | 'empty' | 'quota' | 'unavailable',
    durationMs: number,
  ) => void;
}) {
  const read = options.read ?? publicResources();
  return (
    signal: AbortSignal,
    current: () => boolean,
    choose?: ImageChoice,
    observe?: import('../contracts/media-activity').ObserveMedia,
  ) => {
    let budget: AbortSignal | undefined;
    const sessionSignal = () => (budget ??= AbortSignal.any([signal, AbortSignal.timeout(28_000)]));
    let searches = 0;
    let reads = 0;
    const imageRounds = new Map<string, { round: SearchRound; pending: Promise<void> }>();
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
    ): Promise<VerifiedCandidate | undefined> {
      if (query.kind === 'image') return findPublicImage(limitedRead, candidate, signal, active);
      const original = publicUrl(candidate.url);
      const domain = query.marketplace && marketplaceDomains[query.marketplace];
      if (!original || (domain && !hostMatches(original, domain))) return;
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
      const excerpt = pageExcerpt(page.text, query.query, 260) || cleanText(candidate.excerpt, 240);
      const title = page.title || cleanText(candidate.title, 100);
      if (query.kind === 'facts' && !excerpt) return;
      return { url: url.href, title, excerpt };
    }
    async function attempt(provider: Provider, round: SearchRound) {
      const blocked = stopped();
      if (blocked) {
        round.attempts[provider] = blocked;
        return [];
      }
      const query = round.query;
      const started = performance.now();
      const attemptSignal = AbortSignal.any([sessionSignal(), AbortSignal.timeout(4800)]);
      let result: Awaited<ReturnType<SearchProvider>>;
      try {
        result = await abortable(options[provider](query, attemptSignal), attemptSignal);
      } catch {
        result = 'unavailable';
      }
      const providerMs = Math.max(0, Math.floor(performance.now() - started));
      options.observe?.(
        provider,
        typeof result === 'string' ? result : result.length ? 'ok' : 'empty',
        providerMs,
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
          const candidate = await verify(query, item, verification);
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
      round.attempts[provider] = outcome;
      if (outcome === 'ok') round.found.push(...found);
      return outcome === 'ok' ? found : [];
    }
    async function reserve(round: SearchRound) {
      if (
        round.reserveUsed ||
        (round.query.kind === 'image' && roundStatus(round) === 'ok') ||
        ['cancelled', 'limit', 'selection_unavailable'].includes(roundStatus(round))
      )
        return [];
      round.reserveUsed = true;
      return attempt('tavily', round);
    }
    return {
      async search(query: SearchQuery) {
        const input = coercedQuery(query);
        const blocked = stopped();
        const key = input?.kind === 'image' ? input.query.toLowerCase() : undefined;
        const previous = key && imageRounds.get(key);
        if (previous && !blocked) {
          await previous.pending;
          return {
            round: previous.round,
            found: previous.round.found,
            status: roundStatus(previous.round),
          };
        }
        if (!input || searches >= 6 || blocked)
          return {
            round: undefined,
            found: [],
            status: blocked ?? (input ? ('limit' as const) : ('denied' as const)),
          };
        searches += 1;
        observe?.({ operation: 'search', source: input.kind, outcome: 'started' });
        const round: SearchRound = { query: input, reserveUsed: false, attempts: {}, found: [] };
        const pending = (async () => {
          const initial = await attempt('serper', round);
          if (!initial.length) await reserve(round);
        })();
        if (key) imageRounds.set(key, { round, pending });
        await pending;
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
