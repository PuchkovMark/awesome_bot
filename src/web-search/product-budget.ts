import { isProductBudget } from '../contracts/product-conditions';

// Это числовая проверка явного денежного предела. Поправки словами и смысл
// продолжения определяет общая сверка условий по собственной просьбе автора.
const money =
  /(?<!\p{L})(?:(бюджет(?:ом)?|цена)(?:\s+до)?|до|не (?:дороже|более)|максимум|за)\s*[:—-]?\s*(\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:\s*(тыс(?:\.|яч[аи]?)?|[кk])(?!\p{L}))?(?:\s*(₽|руб(?:\.|лей|ля|ль)?|rub)(?!\p{L}))?(?![\p{L}\d]|[.,:]\d)/giu;

function explicitLimits(text: string) {
  const limits = [];
  for (const match of text.matchAll(money)) {
    const [, label, amount, thousands, rubles] = match;
    const end = match.index + match[0].length;
    if (!rubles && ((!label && !thousands) || /^\s+[\p{L}\d]/u.test(text.slice(end)))) continue;
    const value = Number(amount!.replace(/\s/gu, '')) * (thousands ? 1000 : 1);
    if (isProductBudget(value)) limits.push({ value, start: match.index, end });
  }
  return limits;
}

export function priceLimit(text: string) {
  const values = new Set(explicitLimits(text).map(({ value }) => value));
  if (values.size === 1) return [...values][0];
}

export function withoutBudget(query: string) {
  const [limit] = explicitLimits(query);
  if (!limit) return query;
  return (query.slice(0, limit.start) + ' ' + query.slice(limit.end)).replace(/\s+/gu, ' ').trim();
}

export function checkedBudget(
  parts: readonly string[],
  verified: number | undefined,
  previous: number | undefined,
) {
  const amounts = new Set(parts.flatMap(explicitLimits).map(({ value }) => value));
  if (verified !== undefined) amounts.add(verified);
  if (amounts.size > 1) return 'clarify';
  return [...amounts][0] ?? previous;
}
