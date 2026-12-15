import { isDeepStrictEqual } from 'node:util';
import { abortable, publicResources, publicUrl } from '../../../src/web-search/public-resource';

const operations = {
  rss: ['fetch_feed_entries', 'fetch_article_content'],
  events: ['list_cities', 'search_events', 'get_event'],
  weather: ['openmeteo_search_locations', 'openmeteo_get_forecast'],
  wiki: ['wikipedia_get_summary', 'wikipedia_get_article', 'wikipedia_get_references'],
  market: ['compare_prices', 'compare_from_url', 'compare_verify_offer', 'decision_inspect'],
} as const;

interface Request {
  readonly service: keyof typeof operations;
  readonly name: string;
  readonly args: object;
}

export interface Grant extends Request {
  // Разрешение на конкретный публичный запрос заранее задаёт стенд, включая адреса для чтения.
  readonly urls: readonly string[];
}

type Read = (url: string) => Promise<Buffer>;
type Configuration = {
  readonly grants: readonly Grant[];
  readonly current: () => boolean;
  readonly signal: AbortSignal;
  readonly remainingMs: number;
  readonly transport: NonNullable<Parameters<typeof publicResources>[1]>;
  readonly resolve: NonNullable<Parameters<typeof publicResources>[0]>;
};

const code = { denied: 'denied', limit: 'limit', unavailable: 'unavailable' } as const;
type Status = (typeof code)[keyof typeof code] | 'cancelled' | 'timeout' | 'ok';
type Outcome<T> = { status: 'ok'; value: T } | { status: Exclude<Status, 'ok'> };

// Только для изолированного опыта. В тестах имитируем обращения через общий для всех MCP бюджет.
export function experiment(config: Configuration) {
  const grants = structuredClone(config.grants);
  const read = publicResources(config.resolve, config.transport);
  const deadline = AbortSignal.timeout(Math.max(0, Math.min(config.remainingMs, 28_000)));
  const signal = AbortSignal.any([config.signal, deadline]);
  const diagnostics: { name: string; service: string; status: Status; reads: number }[] = [];
  let rounds = 0;
  let reads = 0;
  const valid = () => config.current() && !signal.aborted;
  async function call<T>(
    request: Request,
    run: (read: Read, signal: AbortSignal) => Promise<T>,
  ): Promise<Outcome<T>> {
    const grant = grants.find(
      (item) =>
        item.service === request.service &&
        item.name === request.name &&
        operations[item.service].some((name) => name === request.name) &&
        isDeepStrictEqual(item.args, request.args),
    );
    if (!grant || !config.current()) return { status: 'denied' };
    if (config.signal.aborted) return { status: 'cancelled' };
    if (config.remainingMs <= 0 || deadline.aborted) return { status: 'timeout' };
    if (rounds >= 6 || reads >= 24) return { status: 'limit' };
    rounds++;
    let pending = true;
    let used = 0;
    const active = () => pending && valid();
    const access: Read = async (input) => {
      const url = publicUrl(input);
      if (!active() || url?.protocol !== 'https:' || !grant.urls.includes(url.href))
        throw code.denied;
      if (reads >= 24) throw code.limit;
      reads++;
      used++;
      const resource = await read(url.href, {
        signal,
        current: active,
        bytes: 1_000_000,
        types: (type) =>
          grant.service === 'rss'
            ? grant.name === 'fetch_feed_entries'
              ? type === 'application/rss+xml'
              : type === 'text/html'
            : type === 'application/json',
        // Перенаправления выключены, даже если следующий хост публичный.
        redirect: () => false,
      });
      if (!active()) throw code.denied;
      if (resource.kind !== 'ok') throw code[resource.kind];
      if (resource.url !== url.href || resource.body.length > 1_000_000) throw code.denied;
      return resource.body;
    };
    let status: Status = 'unavailable';
    try {
      const value = await abortable(run(access, signal), signal);
      if (!active()) throw code.denied;
      if (Buffer.byteLength(JSON.stringify(value)) > 8192) throw code.limit;
      status = 'ok';
      return { status, value };
    } catch (error) {
      status = config.signal.aborted
        ? 'cancelled'
        : deadline.aborted
          ? 'timeout'
          : error === code.denied
            ? 'denied'
            : error === code.limit
              ? 'limit'
              : 'unavailable';
      return { status };
    } finally {
      pending = false;
      diagnostics.push({ service: grant.service, name: grant.name, status, reads: used });
    }
  }
  return { call, diagnostics };
}
