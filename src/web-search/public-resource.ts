import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { BlockList, isIP } from 'node:net';

const forbidden = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  forbidden.addSubnet(address, bits);
const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
for (const [address, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const)
  forbidden.addSubnet(address, bits, 'ipv6');

function publicAddress(address: string) {
  const family = isIP(address);
  return family === 4
    ? !forbidden.check(address)
    : family === 6 && globalIPv6.check(address, 'ipv6') && !forbidden.check(address, 'ipv6');
}

export function publicUrl(value: string) {
  if (!value || value.length > 2048 || /[\s\p{Cc}]/u.test(value)) return;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port)
      return;
    const host = url.hostname.replace(/^\[|\]$/gu, '').replace(/\.$/u, '');
    if (
      isIP(host)
        ? !publicAddress(host)
        : !host.includes('.') || /\.(?:localhost|local|internal|home\.arpa)$/iu.test(host)
    )
      return;
    if (url.hostname.endsWith('.')) {
      if (host.endsWith('.')) return;
      url.hostname = host;
    }
    url.hash = '';
    return url;
  } catch {
    return;
  }
}

export type PublicResource =
  | { readonly kind: 'ok'; readonly url: string; readonly type: string; readonly body: Buffer }
  | { readonly kind: 'denied' | 'unavailable' | 'limit'; readonly reason?: 'redirect' | 'timeout' };

interface ReadOptions {
  readonly signal: AbortSignal;
  readonly bytes: number;
  readonly types: (type: string) => boolean;
  readonly partial?: boolean;
  readonly current?: () => boolean;
  readonly redirect?: (url: URL) => boolean;
}

type Response = PublicResource | { readonly kind: 'redirect'; readonly location: string };
type Transport = (url: URL, address: LookupAddress, options: ReadOptions) => Promise<Response>;

export async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => {});
    signal.throwIfAborted();
  }
  let abort: () => void = () => {};
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

const read: Transport = (url, address, options) =>
  new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http)(
      url,
      {
        agent: false,
        family: address.family,
        lookup: (_host, _options, callback) => callback(null, address.address, address.family),
        signal: options.signal,
        headers: { 'accept-encoding': 'identity', 'user-agent': 'AwesomeBot/1.0' },
      },
      (response) => {
        const finish = (result: Response) => {
          resolve(result);
          response.destroy();
        };
        response.once('error', reject);
        const status = response.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          finish({ kind: 'redirect', location: response.headers.location });
          return;
        }
        const type = response.headers['content-type'] ?? '';
        if (
          status !== 200 ||
          !options.types(type) ||
          (response.headers['content-encoding'] ?? 'identity') !== 'identity'
        ) {
          finish({ kind: 'unavailable' });
          return;
        }
        if (!options.partial && Number(response.headers['content-length']) > options.bytes) {
          finish({ kind: 'limit' });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const success = () =>
          finish({ kind: 'ok', url: url.href, type, body: Buffer.concat(chunks) });
        response.on('data', (chunk: Buffer) => {
          if (size + chunk.length > options.bytes) {
            if (!options.partial) return finish({ kind: 'limit' });
            chunks.push(chunk.subarray(0, options.bytes - size));
            return success();
          }
          size += chunk.length;
          chunks.push(chunk);
        });
        response.once('end', success);
      },
    );
    request.once('error', reject);
    request.end();
  });

export function publicResources(
  resolve: (host: string) => Promise<readonly LookupAddress[]> = (host) =>
    lookup(host, { all: true }),
  transport: Transport = read,
) {
  return async (value: string, options: ReadOptions): Promise<PublicResource> => {
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(4500)]);
    try {
      let url = publicUrl(value);
      const visited = new Set<string>();
      for (let hop = 0; url && hop <= 4; hop += 1) {
        signal.throwIfAborted();
        if (options.current?.() === false) return { kind: 'denied' };
        if (visited.has(url.href) || (hop && options.redirect?.(url) === false))
          return { kind: 'limit', reason: 'redirect' };
        visited.add(url.href);
        const host = url.hostname.replace(/^\[|\]$/gu, '');
        const literal = isIP(host);
        const addresses = literal
          ? [{ address: host, family: literal }]
          : await abortable(resolve(host), signal);
        if (!addresses.length || !addresses.every(({ address }) => publicAddress(address)))
          return { kind: 'denied' };
        if (signal.aborted || options.current?.() === false) return { kind: 'denied' };
        const result = await abortable(
          transport(url, addresses[0]!, { ...options, signal }),
          signal,
        );
        if (result.kind !== 'redirect') return result;
        url = publicUrl(new URL(result.location, url).href);
      }
      return url ? { kind: 'limit', reason: 'redirect' } : { kind: 'denied' };
    } catch {
      if (signal.reason?.name === 'TimeoutError') return { kind: 'limit', reason: 'timeout' };
      return { kind: signal.aborted ? 'limit' : 'unavailable' };
    }
  };
}
