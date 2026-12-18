import type { ProductLink, ProductOffer } from '../products';
import { safeLabel } from './searxng';

/** Не выдаём описание, профиль, имя, контакты, адрес и slug частного объявления. */
export function avitoListing(
  link: ProductLink,
  lines: readonly string[],
  offer: ProductOffer,
): ProductOffer | undefined {
  if (
    !offer.city ||
    !/^[\p{L}-]+(?: [\p{L}-]+){0,2}$/u.test(offer.city) ||
    !safeLabel(offer.city) ||
    !offer.condition ||
    !lines.some((line) => /^Статус:\s*активно$/iu.test(line)) ||
    lines.some((line) =>
      /объявление снято|продано|архив|резерв|аванс|предоплат|за (?:час|день|месяц|метр|килограмм)|аренда|\/\s*(?:мес|сут|час)/iu.test(
        line,
      ),
    )
  )
    return;
  const model = lines
    .map((line) => /^Модель:\s*([A-Za-zА-Яа-яЁё0-9 +./-]{2,55})$/u.exec(line)?.[1])
    .find(Boolean);
  if (!model || !safeLabel(model) || !/[\p{L}]/u.test(model) || !/\d/u.test(model)) return;
  return {
    title: model,
    url: link.url,
    productId: link.id,
    city: offer.city,
    condition: offer.condition,
    evidence: 'card',
    ...(offer.price && { price: offer.price }),
    available: true,
    checkedAt: new Date().toISOString(),
  };
}
