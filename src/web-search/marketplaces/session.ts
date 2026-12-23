import { discoveredProduct, unverifiedOzon } from '../ozon-card';
import { marketList } from '../../contracts/product-conditions';
import { randomBytes } from 'node:crypto';
import type { ObserveMedia } from '../../contracts/media-activity';
import type { networkTime } from '../network-time';
import {
  productEvidence,
  productIdentity,
  productMention,
  mergeEvidence,
  type ProductEvidence,
} from '../product-evidence';
import { productLink, selectProducts, sameProduct, type ProductOffer } from '../products';
import type { RequestPrivacy } from '../request-privacy';
import type { SearchStatus, VerifiedCandidate } from '../search';
import { marketplaces, type SearchQuery } from '../types';
import { loadMarketCard } from './card';
import { indexedTitle, marketWords } from './searxng';
import type { CardResult, IndexPage, MarketDiscovery, MarketQuery, MarketReader } from './types';
import { wbHistory } from './wildberries';

type Choice = Pick<ProductOffer, 'title' | 'variant' | 'condition'>;
interface Batch {
  status: SearchStatus;
  found: VerifiedCandidate[];
  product: ProductEvidence;
}
interface Cursor {
  query: MarketQuery;
  models: readonly Choice[] | undefined;
  seen: Set<string>;
}
type SessionOptions = {
  market: MarketDiscovery | undefined;
  network: ReturnType<typeof networkTime>;
  active: () => boolean;
  read: (previousCard?: string, discoveredOzon?: string) => MarketReader;
  privacy: RequestPrivacy | undefined;
  observe: ObserveMedia | undefined;
};
const handle = () => 'ref_' + randomBytes(9).toString('hex');

export function marketSession({ market, network, active, read, privacy, observe }: SessionOptions) {
  const signal = network.signal;
  const cursors = new Map<string, Cursor>();
  const candidates = new Map<string, { url: string; query: MarketQuery }>();
  const pages = new Map<string, Promise<Batch>>();
  const cards = new Map<string, Promise<CardResult>>();
  const denied = new Set<string>();
  const history = new Map<string, ReturnType<typeof wbHistory>>();
  const canRead = async () =>
    active() && (!privacy?.photo || (await privacy.photo.verify())) && active();
  const blocked = (): Batch => ({
    status: network.expired() ? 'limit' : active() ? 'denied' : 'cancelled',
    found: [],
    product: productEvidence(),
  });
  async function productPage(
    value: string,
    options: {
      previousCard?: string;
      evidence?: ProductEvidence;
      history?: boolean;
      candidate?: string;
    } = {},
  ) {
    const original = productLink(value);
    const source = options.candidate && candidates.get(options.candidate);
    const discoveredOzon =
      source && source.url === value && original?.marketplace === 'ozon' ? value : undefined;
    if (
      !original ||
      !market ||
      !(await canRead()) ||
      privacy?.url(original.url, options.previousCard, discoveredOzon) === false
    )
      return;
    const reader = read(options.previousCard, discoveredOzon);
    let pending = cards.get(original.url);
    if (!pending) {
      pending = loadMarketCard(original, reader, signal).catch(() => ({
        failure: 'unavailable' as const,
      }));
      cards.set(original.url, pending);
    }
    const data = await pending;
    if (
      !(await canRead()) ||
      privacy?.url(original.url, options.previousCard, discoveredOzon) === false
    )
      return;
    if ('failure' in data) {
      if (data.failure === 'denied') denied.add(original.url);
      options.evidence?.failures.add(data.failure);
      observe?.({
        operation: 'product_check',
        outcome: data.failure === 'unavailable' ? 'failed' : data.failure,
      });
      return;
    }
    observe?.({ operation: 'product_check', outcome: 'ok' });
    if (!options.history || original.marketplace !== 'wildberries') return data;
    const past =
      history.get(original.url) ?? wbHistory(original, reader, signal).catch(() => undefined);
    history.set(original.url, past);
    const point = await past;
    if (!(await canRead())) return;
    return point ? { ...data, offer: { ...data.offer, history: point } } : data;
  }
  async function fetchPage(
    query: MarketQuery,
    prior: Set<string>,
    models?: readonly Choice[],
  ): Promise<Batch> {
    const product = productEvidence();
    const found: VerifiedCandidate[] = [];
    const store = query.marketplace;
    let enginesUnavailable: readonly string[] | undefined;
    function finish(state: IndexPage['state'], next?: string): Batch {
      product.pages.push({
        marketplace: store,
        state,
        ...(next && { next }),
        ...(enginesUnavailable?.length && { enginesUnavailable }),
      });
      const status = state === 'repeated' || state === 'no_match' ? 'empty' : state;
      return { status, found, product };
    }
    if (!market || !marketWords(query.query) || !(await canRead())) return blocked();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(6000)]);
    const start = performance.now();
    const response = await network
      .run(deadline, () => market(query, deadline))
      .catch(() => (deadline.aborted ? ('timeout' as const) : ('unavailable' as const)));
    observe?.({
      operation: 'search',
      source: 'product',
      outcome: typeof response === 'string' ? 'failed' : 'ok',
      durationMs: Math.floor(performance.now() - start),
    });
    if (!(await canRead())) return blocked();
    if (typeof response === 'string')
      return finish(response === 'timeout' ? 'timeout' : 'unavailable');
    const items = 'items' in response ? response.items : response;
    if (items.length) product.hadCandidates = true;
    if ('items' in response) enginesUnavailable = response.enginesUnavailable;
    const seen = new Set(prior);
    const choices = [];
    for (const item of items.slice(0, 12)) {
      const link = discoveredProduct(item.url);
      if (!link) {
        const mention = productMention(query, item);
        if (
          mention &&
          privacy?.url(mention.url) !== false &&
          product.mentions.length < 3 &&
          !product.mentions.some((m) => m.url === mention.url)
        ) {
          product.mentions.push(mention);
          observe?.({ operation: 'product_check', outcome: 'mentioned' });
        } else observe?.({ operation: 'product_check', outcome: 'filtered' });
        continue;
      }
      if (link.marketplace !== store) continue;
      if (privacy?.url(link.url, undefined, store === 'ozon' ? link.url : undefined) === false) {
        product.failures.add('denied');
        observe?.({ operation: 'product_check', outcome: 'denied' });
        continue;
      }
      const key = link.id + new URL(link.url).search;
      if (seen.has(key)) continue;
      seen.add(key);
      const candidate = handle();
      candidates.set(candidate, { url: link.url, query });
      const title = store === 'avito' ? '' : indexedTitle(item.title);
      const mention = store === 'ozon' ? unverifiedOzon(query, link, item.title) : undefined;
      choices.push({ candidate, link, title, mention });
    }
    // Модель может открыть оставшиеся позиции отдельно. Не читаем весь каталог.
    const checked = await Promise.all(
      choices
        .slice(0, 4)
        .map((entry) =>
          productPage(entry.link.url, { evidence: product, candidate: entry.candidate }),
        ),
    );
    if (!(await canRead())) return blocked();
    const usable = checked.flatMap((data) =>
      data &&
      (!query.city || query.city.toLowerCase() === data.offer.city?.toLowerCase()) &&
      (!models || models.some((model) => sameProduct(model, data.offer)))
        ? [data.offer]
        : [],
    );
    const selected = selectProducts(
      productIdentity(query),
      usable,
      query.budget,
      usable.length,
      query.allowUsed,
    );
    for (const offer of selected)
      found.push({
        offer,
        url: offer.url,
        title: offer.title,
        excerpt: offer.facts?.join('; ') ?? '',
      });
    for (const [i, { candidate, link, title, mention }] of choices.entries()) {
      if (
        store === 'ozon' &&
        (privacy?.url(link.url, undefined, link.url) === false ||
          (i < checked.length && !checked[i] && denied.has(link.url)))
      ) {
        candidates.delete(candidate);
        product.failures.add('denied');
        continue;
      }
      const data = checked[i];
      const state =
        i >= checked.length
          ? 'unverified'
          : !data
            ? 'unavailable'
            : selected.includes(data.offer)
              ? 'checked'
              : 'excluded';
      if (
        !data &&
        (store === 'ozon' ? mention && i < checked.length : title) &&
        !models &&
        product.mentions.length < 3 &&
        !product.mentions.some((m) => m.url === link.url)
      ) {
        product.mentions.push(
          mention ?? {
            source: 'index',
            url: link.url,
            marketplace: store,
            excerpt: title,
          },
        );
      }
      if (state !== 'excluded')
        product.candidates.push({
          candidate,
          marketplace: store,
          productId: link.id,
          title: data ? data.offer.title : title,
          state,
        });
    }
    let next: string | undefined;
    if (choices.length && query.page < 10) {
      next = handle();
      cursors.set(next, { query: { ...query, page: query.page + 1 }, seen, models });
    }
    if (
      product.failures.size ||
      product.candidates.some((candidate) => candidate.state !== 'checked') ||
      ('partial' in response && response.partial) ||
      (!found.length && product.mentions.length)
    )
      return finish(
        found.length || product.mentions.length || product.candidates.length
          ? 'partial'
          : product.failures.has('denied')
            ? 'partial'
            : 'unavailable',
        next,
      );
    return finish(
      found.length
        ? 'ok'
        : choices.length
          ? 'no_match'
          : prior.size && items.length
            ? 'repeated'
            : 'empty',
      next,
    );
  }
  async function search(input: SearchQuery, models?: readonly Choice[]): Promise<Batch> {
    if (
      !market ||
      input.kind !== 'product' ||
      !active() ||
      !marketWords(input.query) ||
      (input.marketplace && !marketplaces.includes(input.marketplace))
    )
      return blocked();
    const cursor = input.continuation ? cursors.get(input.continuation) : undefined;
    if (
      input.continuation &&
      (!cursor ||
        cursor.query.query !== input.query ||
        cursor.query.marketplace !== input.marketplace ||
        cursor.query.budget !== input.budget ||
        cursor.query.city !== input.city ||
        cursor.query.allowUsed !== input.allowUsed)
    )
      return blocked();
    if (cursor) models = cursor.models;
    const { allowedMarkets, ...request } = input;
    if (
      allowedMarkets !== undefined &&
      (!marketList(allowedMarkets) ||
        (input.marketplace && !allowedMarkets.includes(input.marketplace)))
    )
      return blocked();
    const stores = input.marketplace ? [input.marketplace] : (allowedMarkets ?? marketplaces);
    const batches = await Promise.all(
      stores.map((store) => {
        const query: MarketQuery = cursor?.query ?? {
          ...request,
          kind: 'product',
          marketplace: store,
          page: 1,
        };
        const key = JSON.stringify([
          store,
          query.query,
          query.city,
          query.budget,
          query.allowUsed,
          query.page,
          models,
        ]);
        const pending = pages.get(key) ?? fetchPage(query, cursor?.seen ?? new Set(), models);
        pages.set(key, pending);
        return pending;
      }),
    );
    if (!(await canRead())) return blocked();
    if (batches.length === 1 && batches[0]!.found.length <= 3) {
      const batch = batches[0]!;
      return {
        ...batch,
        product: {
          ...batch.product,
          candidates: batch.product.candidates.filter((c) => c.state !== 'checked'),
        },
      };
    }
    const pool = batches.flatMap((b) => b.found);
    const product = productEvidence();
    for (const batch of batches) mergeEvidence(product, batch.product);
    const selected = selectProducts(
      productIdentity(input),
      pool.map((r) => r.offer!),
      input.budget,
      3,
      input.allowUsed,
    );
    const found = selected.map((offer) => pool.find((r) => r.offer === offer)!);
    const visible = product.candidates.filter(
      (c) => !found.some((item) => item.url === candidates.get(c.candidate)?.url),
    );
    product.candidates.splice(0, product.candidates.length, ...visible);
    const partial = batches.some((b) => b.status !== 'empty' && b.status !== 'ok');
    const status = found.length
      ? partial
        ? 'partial'
        : 'ok'
      : product.mentions.length || product.candidates.length
        ? 'partial'
        : batches.every((b) => b.status === 'empty')
          ? 'empty'
          : batches.every((b) => b.status === 'unavailable')
            ? 'unavailable'
            : 'partial';
    return { status, found, product };
  }
  return {
    search,
    productPage,
    candidate: (key: string) => (active() ? candidates.get(key) : undefined),
    continuation: (key: string) => (active() ? cursors.get(key)?.query : undefined),
  };
}
