import { createRequire } from 'node:module';
import { parse } from 'parse5';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { articleUrl } from '../../../src/web-search/search';
import { openPublicPage } from '../../../src/web-search/public-page';
import { publicResources } from '../../../src/web-search/public-resource';
import { experiment, type Grant } from './experimental-mcp';

type Transport = NonNullable<Parameters<typeof publicResources>[1]>;
type Resolve = NonNullable<Parameters<typeof publicResources>[0]>;
interface XmlElement {
  readonly tagName: string;
  readonly children: ArrayLike<XmlElement>;
  readonly textContent: string;
}
// jsdom уже входит в зависимости тестов. По умолчанию скрипты и сеть отключены.
const { JSDOM } = createRequire(import.meta.url)('jsdom') as {
  JSDOM: new (
    source: string,
    options: { contentType: 'application/xml' },
  ) => {
    window: { document: { documentElement: XmlElement }; close(): void };
  };
};
export type Entry = { url: string; published: string };
function sameSite(site: string, value: string) {
  const url = articleUrl(value);
  return url && new URL(url).origin === site ? url : undefined;
}
export function discover(site: string, html: string) {
  const doc = parse(html);
  const root = doc.childNodes.find((n) => 'tagName' in n && n.tagName === 'html');
  const head =
    root &&
    'childNodes' in root &&
    root.childNodes.find((n) => 'tagName' in n && n.tagName === 'head');
  if (!head || !('childNodes' in head)) return;
  let url, name;
  for (const el of head.childNodes) {
    if (!('tagName' in el)) continue;
    if (el.tagName === 'title') {
      const text = el.childNodes[0];
      if (text && 'value' in text) name = text.value.trim();
    }
    if (el.tagName !== 'link') continue;
    const attr = (key: string) => el.attrs.find((a) => a.name === key)?.value;
    const href = attr('href');
    if (!href || attr('rel') !== 'alternate' || attr('type') !== 'application/rss+xml') continue;
    const candidate = URL.parse(href, site);
    if (candidate) url = sameSite(site, candidate.href);
  }
  return url && name ? { url, name } : undefined;
}
export function entries(bytes: Buffer, site: string, issuer: string) {
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  // Никаких DTD, сущностей, внешних стилей или включаемых файлов.
  if (/<!\s*(?:DOCTYPE|ENTITY)|<\?xml-stylesheet|xmlns:|<\w+:/iu.test(xml))
    throw Error('blocked_xml');
  const parser = new JSDOM(xml, { contentType: 'application/xml' });
  try {
    const root = parser.window.document.documentElement;
    const channel = root.children[0];
    if (root.tagName !== 'rss' || root.children.length !== 1 || channel?.tagName !== 'channel')
      throw Error('bad_rss');
    function field(element: XmlElement, tag: string) {
      const list = Array.from(element.children).filter((e) => e.tagName === tag);
      if (list.length !== 1 || list[0]!.children.length) return '';
      return list[0]!.textContent.trim();
    }
    if (field(channel, 'title') !== issuer || field(channel, 'link') !== site + '/')
      throw Error('wrong_issuer');
    const result: Entry[] = [];
    for (const node of Array.from(channel.children)
      .filter((n) => n.tagName === 'item')
      .slice(0, 10)) {
      const url = sameSite(site, field(node, 'link'));
      if (!url) continue;
      const published = field(node, 'pubDate');
      // Заголовок, XML и описание не становятся аргументами инструментов.
      result.push({ url, published });
    }
    return result;
  } finally {
    parser.window.close();
  }
}
type Name = 'fetch_feed_entries' | 'fetch_article_content';
type Reader = {
  call(name: Name, url: string): Promise<unknown>;
  close(): Promise<void>;
};
interface Config {
  site: string;
  issuer: string;
  feed: string;
  signal: AbortSignal;
  current(): boolean;
  remainingMs: number;
  resolve: Resolve;
  transport: Transport;
  report(): void;
}
export async function feedReader(mcp: boolean, config: Config): Promise<Reader> {
  const { site, issuer, signal, current, resolve, transport } = config;
  const read = publicResources(resolve, transport);
  const valid = (name: Name, url: string) =>
    current() &&
    !signal.aborted &&
    sameSite(site, url) === url &&
    (name === 'fetch_feed_entries' ? url === config.feed : url !== config.feed);
  async function parseBody(name: Name, url: string, body: Buffer) {
    if (name === 'fetch_feed_entries') return entries(body, site, issuer);
    const page = await openPublicPage(
      async () => ({ kind: 'ok', type: 'text/html', body, url }),
      url,
      signal,
      () => false,
    );
    return page.kind === 'ok' ? page.text : null;
  }
  if (!mcp)
    return {
      async call(name, url) {
        if (!valid(name, url)) return;
        const response = await read(url, {
          signal,
          current,
          bytes: 1_000_000,
          redirect: () => false,
          types: (type) =>
            type === (name === 'fetch_feed_entries' ? 'application/rss+xml' : 'text/html'),
        });
        if (response.kind !== 'ok' || response.url !== url || !valid(name, url)) return;
        return parseBody(name, url, response.body);
      },
      async close() {},
    };
  // Реальный обмен MCP в памяти. Обработчики двух методов RSS Reader и сеть подменены.
  const client = new Client({ name: 'news-trial', version: '1' });
  const server = new Server(
    { name: 'rss-reader-fixture', version: '1' },
    { capabilities: { tools: {} } },
  );
  const [outbound, inbound] = InMemoryTransport.createLinkedPair();
  let grant: Grant | undefined;
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const name = params.name;
    const url = params.arguments?.url;
    if (
      !grant ||
      (name !== 'fetch_feed_entries' && name !== 'fetch_article_content') ||
      typeof url !== 'string' ||
      !valid(name, url)
    )
      throw Error('denied');
    const lab = experiment({
      grants: [grant],
      current,
      signal,
      remainingMs: config.remainingMs,
      resolve,
      transport,
    });
    const result = await lab.call(
      { service: 'rss', name, args: params.arguments! },
      async (access) => parseBody(name, url, await access(url)),
    );
    return { content: [{ type: 'text', text: JSON.stringify(result) }] };
  });
  await server.connect(inbound);
  await client.connect(outbound);
  return {
    async call(name, url) {
      if (!valid(name, url)) return;
      const args = { url, ...(name === 'fetch_feed_entries' && { limit: 10 }) };
      grant = { service: 'rss', name, args, urls: [url] };
      try {
        config.report();
        const response = await client.callTool({ name, arguments: args }, undefined, { signal });
        const part = Array.isArray(response.content) && response.content[0];
        if (response.isError || part?.type !== 'text' || !valid(name, url)) return;
        const data = JSON.parse(part.text);
        return data.status === 'ok' ? data.value : undefined;
      } finally {
        grant = undefined;
      }
    },
    async close() {
      await client.close();
      await server.close();
    },
  };
}
