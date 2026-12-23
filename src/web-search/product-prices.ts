import { isOfferIdentifier } from './marketplaces/yandex-market';

const unrelated =
  /предоплат|аванс|в месяц|в день|за месяц|за килограмм|за час|\/\s*мес|рассрочк|оптова|плат[её]ж|купон|кешб[еэ]к|бонус|доставк|старая цена|экономия|зач[её]ркнут|скидк|акци[яию]|акционн|%/iu;
const metadata =
  /^(?:продавец|город|регион|вариант|память|комплектация|состояние|в наличии|есть в продаже|нет в наличии|нет в продаже|распродан|закончился|уценка|б\/у)(?:\s|:|$)/iu;

type Label = 'обычная' | 'карта' | 'кошелёк' | 'подписка' | 'особые условия' | 'исключить';
function label(text: string): Label | undefined {
  if (unrelated.test(text)) return 'исключить';
  const regular = /без (?:карты|кошелька|подписки)|обычн/iu.test(text);
  const conditional =
    /^(?:кошел[её]к|подписка|карта)(?: |$)|(?:по|с|при оплате) (?:\S+ )?карт|карт(?:а|ой) (?:ozon|wb|яндекс)|(?:с|по) (?:\S+ )?(?:кошел|подписк)|с промокод/iu.test(
      text,
    );
  if (conditional && regular) return 'исключить';
  if (regular) return 'обычная';
  if (!conditional) return;
  if (/кошел/iu.test(text)) return 'кошелёк';
  if (/подписк/iu.test(text)) return 'подписка';
  return /карт/iu.test(text) ? 'карта' : 'особые условия';
}

const currency = /₽|руб(?:\.|лей|ля|ль)?|RUB/iu;
// Вся числовая часть должна соответствовать формату. Повторного поиска с середины суммы нет.
const amount =
  /^([^\d]*?)(\d{1,3}(?: \d{3})+|\d+)(?:[.,](\d{2}))? ?(?:₽|руб(?:\.|лей|ля|ль)?|RUB)(?!\p{L})([^\d]*)$/iu;
function quotedPrice(line: string) {
  const match = amount.exec(line);
  if (!match) return;
  const before = match[1]!.trim();
  const after = match[4]!.trim();
  const kind = label((before + ' ' + after).trim());
  if (
    kind === 'исключить' ||
    /^(?:продавец|отзыв|комментарий|доставка|вариант|город)(?: |:|$)/iu.test(before) ||
    /(?:^|\s)(?:от|до|вместо)\s*$/iu.test(before)
  )
    return;
  if (!kind && (!/^(?:цена|стоимость)?\s*[:—]?$/iu.test(before) || !/^[.!]?$/u.test(after))) return;
  const kopecks = Number(match[2]!.replaceAll(' ', '') + (match[3] ?? '00'));
  if (kopecks <= 0 || !Number.isSafeInteger(kopecks)) return;
  const rubles = kopecks / 100;
  if (Math.round(rubles * 100) !== kopecks) return;
  return { rubles, kind, standalone: !before };
}

// Делим только между суммами. Запятая внутри числа или перед подписью остаётся на месте.
function sections(line: string) {
  const parts: string[] = [];
  let start = 0;
  for (const match of line.matchAll(/,\s+|\s+и\s+/giu)) {
    const end = match.index + match[0].length;
    const candidate = line.slice(start, match.index);
    const next = line.slice(end).split(/,\s+|\s+и\s+/iu, 1)[0]!;
    if (currency.test(candidate) && currency.test(next)) {
      parts.push(candidate);
      start = end;
    }
  }
  return [...parts, line.slice(start)];
}

export function offerPrices(lines: readonly string[]) {
  const fields = lines.flatMap(sections);
  const prices = fields.map(quotedPrice);
  const regular = new Set<number>();
  const conditional = new Map<number, Label>();
  for (const [index, price] of prices.entries()) {
    if (!price) continue;
    const previous = fields[index - 1];
    const labels = new Set<Label>();
    if (price.kind) labels.add(price.kind);
    for (const direction of [-1, 1]) {
      const neighbor = fields[index + direction];
      if (
        !neighbor ||
        currency.test(neighbor) ||
        metadata.test(neighbor) ||
        /^доставка\s*[:—-]/iu.test(neighbor)
      )
        continue;
      const caption = label(neighbor);
      if (!caption) continue;
      const other = prices[index + 2 * direction];
      // Между двумя суммами подпись относится только к оставшейся без пояснения.
      if (other && price.kind) continue;
      labels.add(other && !other.kind ? 'исключить' : caption);
    }
    if (labels.size > 1 || labels.has('исключить')) continue;
    if (
      price.standalone &&
      previous &&
      !labels.size &&
      !prices[index - 1] &&
      !metadata.test(previous) &&
      !isOfferIdentifier(previous) &&
      !/^(?:цена|стоимость)\s*:?$/iu.test(previous)
    )
      continue;
    const [kind] = labels;
    if (!kind || kind === 'обычная') regular.add(price.rubles);
    else conditional.set(price.rubles, kind);
  }
  const [price] = regular;
  const [special] = conditional;
  return {
    ...(regular.size === 1 && price !== undefined && { price }),
    ...(conditional.size === 1 && special && { conditionalPrice: special[0], payment: special[1] }),
  };
}
