export const marketplaces = ['ozon', 'wildberries', 'yandex_market', 'avito'] as const;
export type Marketplace = (typeof marketplaces)[number];

export interface ProductConstraints {
  readonly markets: 'all' | readonly Marketplace[];
  readonly allowUsed: boolean;
}

export type ProductDecision =
  | ({
      readonly kind: 'allowed';
      readonly mode: 'new' | 'continue';
      readonly position?: number;
      readonly budget?: number;
    } & ProductConstraints)
  | { readonly kind: 'clarify' | 'unavailable' };

export function marketList(value: unknown): value is readonly Marketplace[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= marketplaces.length &&
    new Set(value).size === value.length &&
    value.every((store) => marketplaces.includes(store))
  );
}

export function isProductBudget(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 100_000_000;
}
