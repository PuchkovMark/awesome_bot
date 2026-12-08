import type { FoundPresentationImage } from '../contracts/presentation-image';
import { findPublicImage } from './image';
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

interface SearchRound {
  readonly query: SearchQuery;
  reserveUsed: boolean;
  unavailable: boolean;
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
  return (signal: AbortSignal, current: () => boolean) => {
    let budget: AbortSignal | undefined;
    const sessionSignal = () => (budget ??= AbortSignal.any([signal, AbortSignal.timeout(28_000)]));
    let searches = 0;
    let reads = 0;
    const active = () => !sessionSignal().aborted && current();
    const limitedRead: typeof read = (url, args) =>
      active() && reads++ < 24
        ? read(url, { ...args, signal: AbortSignal.any([args.signal, sessionSignal()]) })
        : Promise.resolve({ kind: 'limit' });
    const open = async (url: string, query = '') => {
      const page = await openPublicPage(limitedRead, url, sessionSignal());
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
      if (query.kind === 'image') return findPublicImage(limitedRead, candidate, signal);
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
    async function attempt(provider: 'serper' | 'tavily', round: SearchRound) {
      if (!active()) return [];
      const query = round.query;
      const started = performance.now();
      const attemptSignal = AbortSignal.any([sessionSignal(), AbortSignal.timeout(4800)]);
      let result: Awaited<ReturnType<SearchProvider>>;
      try {
        result = await abortable(options[provider](query, attemptSignal), attemptSignal);
      } catch {
        result = 'unavailable';
      }
      if (typeof result === 'string') round.unavailable = true;
      const found: VerifiedCandidate[] = [];
      if (typeof result !== 'string') {
        const verification = AbortSignal.any([sessionSignal(), AbortSignal.timeout(6000)]);
        const seen = new Set<string>();
        for (const item of result.slice(0, 6)) {
          if (!active() || verification.aborted || found.length === 3) break;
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
      }
      options.observe?.(
        provider,
        typeof result === 'string' ? result : found.length ? 'ok' : 'empty',
        Math.floor(performance.now() - started),
      );
      return found;
    }
    async function reserve(round: SearchRound) {
      if (round.reserveUsed || !active()) return [];
      round.reserveUsed = true;
      return attempt('tavily', round);
    }
    return {
      async search(query: SearchQuery) {
        const input = coercedQuery(query);
        if (!input || searches >= 6 || !active()) return { round: undefined, found: [] };
        searches += 1;
        const round: SearchRound = { query: input, reserveUsed: false, unavailable: false };
        const initial = await attempt('serper', round);
        return { round, found: initial.length ? initial : await reserve(round) };
      },
      reserve,
      open,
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
