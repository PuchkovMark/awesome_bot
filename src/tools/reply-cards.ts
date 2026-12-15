interface ShownItem {
  readonly name: string;
  readonly itemId: string;
  readonly kind: string;
  readonly position: number;
  readonly sourceId?: number;
  readonly address?: string;
  readonly url?: string;
  readonly latitude?: number;
  readonly longitude?: number;
}
import { unquotedParts } from '../core/author-text';

export function usablePlaces(items: readonly ShownItem[]) {
  return (
    items.length > 0 &&
    items.length <= 5 &&
    items.every(
      (item, index) =>
        item.kind === 'place' &&
        item.position === index + 1 &&
        item.sourceId === undefined &&
        !!item.name.trim() &&
        item.name.length <= 100 &&
        !/[\p{Cc}\p{Cf}[\]@?]/u.test(item.name + (item.address ?? '')) &&
        (item.address?.length ?? 0) <= 180,
    ) &&
    new Set(items.map((item) => item.itemId)).size === items.length
  );
}

export function selectionNumber(text: string) {
  const nums = unquotedParts(text)
    .flatMap((part) => [
      ...part.matchAll(
        /(?<![\p{L}\d])(?:перв(?:ый|ое|ую|ая|ого)|втор(?:ой|ое|ую|ая|ого)|трет(?:ий|ье|ью|ья|ьего)|четверт(?:ый|ое|ую|ая|ого)|пят(?:ый|ое|ую|ая|ого)|[1-5])(?![\p{L}\d])/gu,
      ),
    ])
    .map(([value]) =>
      value.length === 1
        ? Number(value)
        : ['перв', 'втор', 'трет', 'четверт', 'пят'].findIndex((x) => value.startsWith(x)) + 1,
    );
  return nums.length === 1 ? nums[0] : undefined;
}
export function choicesForPlaces(items: readonly ShownItem[]) {
  return items.flatMap((item) => [item.position + '. Подробнее', item.position + '. На карте']);
}
export function sameBranch(items: readonly ShownItem[], item: ShownItem) {
  const names = items.filter(
    (i) => i.name.trim().toLocaleLowerCase('ru') === item.name.trim().toLocaleLowerCase('ru'),
  );
  return (
    names.length === 1 ||
    (!!item.address &&
      names.every((i) => !!i.address) &&
      new Set(names.map((i) => i.address!.trim().toLocaleLowerCase('ru'))).size === names.length)
  );
}

export function placesText(items: readonly ShownItem[]) {
  const lines = items.map(
    (item) => item.position + '. ' + item.name + (item.address ? ' — ' + item.address : ''),
  );
  const question =
    items.length === 2
      ? 'Какой вариант выбираешь, первый или второй?'
      : 'Ответь на список номером варианта.';
  return [...lines, 'Могу показать подробности или точку на карте.', question].join('\n');
}

function publicUrl(url?: string) {
  if (!url || url.length > 512 || /[\s<>[\]]/u.test(url)) return;
  try {
    const parsed = new URL(url);
    if (
      ['https:', 'http:'].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password &&
      !parsed.port &&
      parsed.hostname.includes('.') &&
      !/^(?:[\d.]+|localhost|.*\.local)$/iu.test(parsed.hostname)
    )
      return parsed.href;
  } catch {
    return;
  }
}

export function placeReply(items: readonly ShownItem[], item: ShownItem, map: boolean) {
  if (!sameBranch(items, item)) return { text: 'Уточни адрес филиала, пожалуйста.' };
  const link = publicUrl(item.url);
  const text = [item.name, item.address, link].filter(Boolean).join('\n');
  const { latitude, longitude } = item;
  if (
    map &&
    item.kind === 'place' &&
    item.address?.trim() &&
    item.sourceId === undefined &&
    typeof latitude === 'number' &&
    Number.isFinite(latitude) &&
    Math.abs(latitude) <= 90 &&
    typeof longitude === 'number' &&
    Number.isFinite(longitude) &&
    Math.abs(longitude) <= 180 &&
    (latitude !== 0 || longitude !== 0)
  )
    return { text, point: { latitude, longitude } };
  if (map && !item.address && !link)
    return { text: 'У меня нет подтверждённого адреса этого места. Уточни филиал.' };
  return { text };
}
