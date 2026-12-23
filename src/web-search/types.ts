export const searchKinds = [
  'facts',
  'image',
  'video',
  'audio',
  'pdf',
  'product',
  'news',
  'places',
] as const;
export const searchProviders = ['serper', 'tavily'] as const;
export type SearchProviderName = (typeof searchProviders)[number];
export type SearchKind = (typeof searchKinds)[number];
import type { Marketplace } from '../contracts/product-conditions';
export { marketplaces, type Marketplace } from '../contracts/product-conditions';

export interface SearchQuery {
  readonly query: string;
  readonly kind: SearchKind;
  readonly marketplace?: Marketplace;
  readonly allowedMarkets?: readonly Marketplace[];
  readonly budget?: number;
  readonly allowUsed?: boolean;
  readonly continuation?: string;
  readonly city?: string;
  readonly depth?: 'basic' | 'advanced';
  readonly includeAnswer?: boolean;
  readonly country?: string;
  readonly language?: string;
}

export interface SearchCandidate {
  /** Страница публикации либо сам файл, когда страница неизвестна. */
  readonly url: string;
  readonly title: string;
  readonly excerpt: string;
  readonly imageUrl?: string;
  readonly published?: string;
  readonly eventTime?: string;
  readonly modified?: string;
  readonly newsLocation?: string;
  readonly dateSource?: 'page' | 'provider';
  readonly address?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly providerAnswer?: string;
}

export type ProviderResult = readonly SearchCandidate[] | 'unavailable' | 'quota' | 'timeout';
export type SearchProvider = (query: SearchQuery, signal: AbortSignal) => Promise<ProviderResult>;
export const marketplaceDomains = {
  ozon: 'ozon.ru',
  wildberries: 'wildberries.ru',
  yandex_market: 'market.yandex.ru',
  avito: 'avito.ru',
} as const;

export async function providerJson(
  request: typeof fetch,
  endpoint: string,
  headers: Record<string, string>,
  body: object | undefined,
  signal: AbortSignal,
): Promise<Record<string, unknown> | 'unavailable' | 'quota' | 'timeout'> {
  try {
    const response = await request(endpoint, {
      method: body ? 'POST' : 'GET',
      headers: { ...headers, 'content-type': 'application/json' },
      signal,
      redirect: 'error',
      ...(body && { body: JSON.stringify(body) }),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return [402, 429, 432, 433].includes(response.status) ? 'quota' : 'unavailable';
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 256_000) return 'unavailable';
      chunks.push(chunk);
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : 'unavailable';
  } catch (error) {
    return signal.reason?.name === 'TimeoutError' ||
      (error instanceof Error && error.name === 'TimeoutError')
      ? 'timeout'
      : 'unavailable';
  }
}

export function rows(value: unknown): readonly Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.slice(0, 12).filter((item) => item && typeof item === 'object' && !Array.isArray(item))
    : [];
}

export function string(value: unknown) {
  return typeof value === 'string' ? value : '';
}
