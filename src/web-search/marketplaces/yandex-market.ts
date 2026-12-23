import type { ProductLink } from '../products';

const idsPattern = /^(?:артикул|код товара|номер объявления)\s*:\s*(\d{1,20})$/iu;
const skusPattern = /^SKU\s*:\s*(\d{1,20})$/iu;
const offersPattern = /^(?:offerId|номер предложения)\s*:\s*(\d{1,20})$/iu;

export function isOfferIdentifier(line: string): boolean {
  return idsPattern.test(line) || skusPattern.test(line) || offersPattern.test(line);
}

// Идентификаторы предложений бывают длиннее безопасного диапазона Number.
export function offerIdentity(link: ProductLink, lines: readonly string[]) {
  const url = new URL(link.url);
  const numbers = (pattern: RegExp) =>
    new Set(lines.flatMap((line) => pattern.exec(line)?.[1] ?? []));
  const ids = numbers(idsPattern);
  const skus = numbers(skusPattern);
  const offers = numbers(offersPattern);
  const [sku] = skus;
  const [offerId] = offers;
  if (
    (ids.size && !ids.has(link.id)) ||
    ids.size > 1 ||
    skus.size > 1 ||
    offers.size > 1 ||
    (url.searchParams.has('sku') && url.searchParams.get('sku') !== sku) ||
    (url.searchParams.has('offerId') && url.searchParams.get('offerId') !== offerId)
  )
    return;
  return { productId: link.id, ...(sku && { sku }), ...(offerId && { offerId }) };
}
