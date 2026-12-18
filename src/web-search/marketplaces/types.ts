import type { SearchQuery, ProviderResult, SearchCandidate, Marketplace } from '../types';
import type { ProductFailure } from '../product-evidence';
import type { ProductOffer } from '../products';
import type { publicResources } from '../public-resource';

export interface MarketQuery extends SearchQuery {
  kind: 'product';
  marketplace: Marketplace;
  page: number;
}
export type MarketDiscovery = (
  query: MarketQuery,
  signal: AbortSignal,
) => Promise<
  | ProviderResult
  | { items: readonly SearchCandidate[]; partial: boolean; enginesUnavailable?: readonly string[] }
>;
export type MarketReader = ReturnType<typeof publicResources>;
export interface Card {
  readonly offer: ProductOffer;
  readonly text: string;
  readonly reviews: readonly Review[];
}
export interface Review {
  readonly id: string;
  readonly text: string;
}
export type CardResult = Card | { failure: ProductFailure };
export interface IndexPosition {
  readonly candidate: string;
  readonly marketplace: Marketplace;
  readonly title: string;
  readonly productId: string;
  readonly state: 'unverified' | 'unavailable' | 'checked' | 'excluded';
}
export interface IndexPage {
  readonly marketplace: Marketplace;
  readonly state: 'empty' | 'partial' | 'unavailable' | 'ok' | 'repeated' | 'timeout' | 'no_match';
  readonly next?: string;
  readonly enginesUnavailable?: readonly string[];
}
