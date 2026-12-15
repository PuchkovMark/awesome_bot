import { articleUrl, webSearch } from '../../../src/web-search/search';
import { publicResources } from '../../../src/web-search/public-resource';
import { discover, feedReader, type Entry } from './news-feed-reader';
import {
  address,
  article,
  cutoff,
  dayStart,
  feed,
  feedUrl,
  home,
  origin,
  outlet,
  scenarios,
  stories,
  type ScenarioName,
  type Story,
} from './news-snapshots';

export type Arm = 'web' | 'direct' | 'mcp';
interface Modifications {
  controlAddress?: string;
  xml?: string;
  homepage?: string;
  articleSuffix?: string;
  redirect?: string;
  privateDns?: boolean;
  missingProvider?: boolean;
  maxReads?: number;
  maxMs?: number;
  signal?: AbortSignal;
  current?: () => boolean;
  onRead?: (url: string) => void;
  freezeFeed?: boolean;
}
type Fact = { event: string; fact: string; url: string };
type Transport = NonNullable<Parameters<typeof publicResources>[1]>;
const start = Date.parse(dayStart),
  end = Date.parse(cutoff);
const within = (value: string) => Date.parse(value) >= start && Date.parse(value) <= end;

export async function newsTrial(name: ScenarioName, arm: Arm, options: Modifications = {}) {
  const began = performance.now();
  const scenario = scenarios[name];
  const lifetime = Math.min(28000, options.maxMs ?? 28000);
  const limit = Math.min(24, options.maxReads ?? 24);
  const deadline = AbortSignal.timeout(lifetime);
  const caller = options.signal ?? new AbortController().signal;
  const signal = AbortSignal.any([deadline, caller]);
  const allowed = () => !caller.aborted && (options.current?.() ?? true);
  const current = () => allowed() && !signal.aborted && performance.now() - began < lifetime;
  const calls: string[] = [];
  let discovery = 0,
    extraction = 0,
    mcp = 0,
    reads = 0,
    rounds = 0;
  let duplicates = 0,
    excludedDates = 0;
  let phase: 'web' | 'discover' | 'extract' = 'web';
  const facts = new Map<string, Fact>();
  const visited = new Set<string>();
  const resolve = async () => [
    { address: options.privateDns ? '10.0.0.1' : '93.184.216.34', family: 4 },
  ];
  const network: Transport = async (url, _address, guard) => {
    if (!current() || !articleUrl(url.href) || url.origin !== origin) return { kind: 'denied' };
    if (reads >= limit) return { kind: 'limit' };
    reads++;
    if (phase === 'discover') discovery++;
    if (phase === 'extract') extraction++;
    calls.push(url.href);
    options.onRead?.(url.href);
    if (!current()) return { kind: 'denied' };
    if (url.href === feedUrl && options.redirect)
      return { kind: 'redirect', location: options.redirect };
    if (url.href === feedUrl && options.freezeFeed) return new Promise<never>(() => {});
    const type = url.href === feedUrl ? 'application/rss+xml' : 'text/html';
    if (!guard.types(type)) return { kind: 'denied' };
    let text: string;
    if (url.href === origin + '/')
      text = options.homepage ?? (scenario.discoverable ? home : '<html><head></head></html>');
    else if (url.href === feedUrl) text = options.xml ?? feed(scenario.feed);
    else {
      const id = (Object.keys(stories) as Story[]).find((key) => address(key) === url.href);
      if (!id) return { kind: 'unavailable' };
      text = article(id) + (options.articleSuffix ?? '');
    }
    const body = Buffer.from(text);
    if (body.length > guard.bytes) return { kind: 'limit' };
    return { kind: 'ok', type, body, url: url.href };
  };
  const read = publicResources(resolve, network);
  const search = webSearch({
    read,
    serper: async (request) => {
      if (!current() || request.query !== scenario.query || request.kind !== 'news')
        return 'unavailable';
      rounds++;
      calls.push('serper ' + request.query);
      if (options.missingProvider) return 'unavailable';
      return scenario.listed.map((id) => ({
        title: stories[id].fact,
        url: address(id),
        excerpt: '',
        published: stories[id].published,
      }));
    },
  })(signal, current);
  function accept(url: string, text: string, date: string) {
    if (!current()) return;
    const [city, topic, event, fact, published] = text.trim().split(' • ');
    if (
      !fact ||
      !event ||
      !published ||
      !city ||
      !topic ||
      (scenario.city && city !== scenario.city) ||
      (scenario.topic && topic !== scenario.topic)
    )
      return;
    if (!within(event) || !within(published) || Date.parse(published) !== Date.parse(date)) {
      excludedDates++;
      return;
    }
    const key = event + ' ' + fact;
    if (facts.has(key)) duplicates++;
    else facts.set(key, { event, fact, url });
  }
  const base = await search.search({ kind: 'news', query: scenario.query });
  for (const row of base.found) {
    visited.add(row.url);
    accept(row.url, row.excerpt, row.published ?? '');
  }
  let discovered = false,
    readFeed = false;
  async function extend() {
    const first = base.found[0];
    if (!first || !current() || arm === 'web' || reads >= limit) return;
    const site = new URL(first.url).origin;
    let found;
    if (options.controlAddress !== undefined) {
      if (
        articleUrl(options.controlAddress) !== options.controlAddress ||
        new URL(options.controlAddress).origin !== site
      )
        return;
      found = { url: options.controlAddress, name: outlet };
    } else {
      phase = 'discover';
      const front = await read(site + '/', {
        signal,
        current,
        bytes: 480000,
        types: (type) => type === 'text/html',
        redirect: () => false,
      });
      if (!current() || front.kind !== 'ok' || front.url !== site + '/') return;
      found = discover(site, front.body.toString());
      discovered = !!found;
    }
    if (!found || !current() || reads >= limit) return;
    phase = 'extract';
    const access = await feedReader(arm === 'mcp', {
      site,
      issuer: found.name,
      feed: found.url,
      signal,
      current,
      resolve,
      transport: network,
      remainingMs: Math.max(0, Math.floor(lifetime - (performance.now() - began))),
      report() {
        mcp++;
      },
    });
    try {
      rounds++;
      const raw = await access.call('fetch_feed_entries', found.url);
      if (!Array.isArray(raw) || !current()) return;
      readFeed = true;
      for (const entry of raw as Entry[]) {
        if (!current() || reads >= limit || rounds >= 6) return;
        if (!within(entry.published)) {
          excludedDates++;
          continue;
        }
        if (visited.has(entry.url)) {
          duplicates++;
          continue;
        }
        visited.add(entry.url);
        rounds++;
        const body = await access.call('fetch_article_content', entry.url);
        if (typeof body === 'string') accept(entry.url, body, entry.published);
      }
    } finally {
      await access.close();
    }
  }
  try {
    await extend();
  } catch {
    // Сбой ленты не аннулирует подтверждённые результаты поиска.
  }
  const shown = allowed()
    ? Array.from(facts.values()).sort((a, b) => a.event.localeCompare(b.event))
    : [];
  const expected = scenario.reference.map((id) => stories[id].fact);
  const confirmed = shown.filter((row) => expected.includes(row.fact)).length;
  const wrongDates = shown.filter((row) => !within(row.event)).length;
  const tokens = Math.ceil(
    Buffer.byteLength(JSON.stringify({ question: scenario.query, shown, partial: true })) / 4,
  );
  return {
    name,
    arm,
    discovered,
    readFeed,
    shown,
    partial: true,
    confirmed,
    missed: expected.length - confirmed,
    duplicates,
    wrongDates,
    excludedDates,
    reads,
    discovery,
    extraction,
    rounds,
    mcp,
    calls,
    tokens,
    elapsed: Math.round((performance.now() - began) * 100) / 100,
  };
}
