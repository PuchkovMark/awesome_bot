import { safeLabel } from './searxng';
import type { Review } from './types';

// Открытая карточка может содержать отзывы о других модификациях.
// Принимаем только записи с явным артикулом, без имени автора.
export function taggedReviews(lines: readonly string[], id: string): Review[] {
  const records = new Map<string, Review>();
  for (const line of lines) {
    const match = /^Отзыв\s+(\d{1,20})\s+\((?:артикул|SKU)\s+(\d{1,20})\)\s*[:—-]\s*(.+)$/iu.exec(
      line,
    );
    if (!match || match[2] !== id) continue;
    const text = safeLabel(match[3]!, 180);
    if (text && !records.has(match[1]!)) records.set(match[1]!, { id: match[1]!, text });
  }
  return [...records.values()];
}
export function reviewSummary(reviews: readonly Review[]) {
  const lines = [...new Set(reviews.map((row) => row.text))];
  const shipping = /курьер|доставк|упаковк|продавец/iu;
  const product = lines.filter((line) => !shipping.test(line));
  const delivery = lines.filter((line) => shipping.test(line));
  const terms = new Map<string, number>();
  for (const review of product) {
    const words = new Set(
      review
        .toLowerCase()
        .replaceAll('ё', 'е')
        .match(/\p{L}{4,}/gu) ?? [],
    );
    for (const word of words) terms.set(word, (terms.get(word) ?? 0) + 1);
  }
  return JSON.stringify({
    reviews: lines.length ? 'partial' : 'unavailable',
    count: lines.length,
    order: 'unknown',
    repeatedTerms: [...terms]
      .filter(([, n]) => n > 1)
      .slice(0, 6)
      .map(([word]) => word),
    product: product.slice(0, 4),
    delivery: delivery.slice(0, 2),
  });
}
