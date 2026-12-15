import { unquotedParts } from './author-text';

/** Номер относится к ссылке, только если они видны на одной строке и однозначны. */
export function visibleSelectionLinks(text: string) {
  const positions = new Map<number, string | undefined>();
  const urls = new Map<string, number | undefined>();
  for (const line of text.split(/\r?\n/u)) {
    const label = /^\s*(?:[-*•]\s+)?(?:\*\*)?([1-9]\d?)[.):](?:\*\*)?\s+/u.exec(line);
    if (!label) continue;
    const position = Number(label[1]);
    if (position > 20) continue;
    const links = line.match(/https?:\/\/[^\s<>"«»]+/giu) ?? [];
    const url = links.length === 1 ? links[0]!.replace(/[.,;!?)\]]+$/u, '') : undefined;
    positions.set(position, positions.has(position) ? undefined : url);
    if (url) urls.set(url, urls.has(url) ? undefined : position);
  }
  const result = new Map<string, number>();
  for (const [position, url] of positions)
    if (url && urls.get(url) === position) result.set(url, position);
  return result;
}

const ordinals = [
  'перв',
  'втор',
  'трет',
  'четверт',
  'пят',
  'шест',
  'седьм',
  'восьм',
  'девят',
  'десят',
];

/** Выбранные пользователем позиции в указанном им порядке, без цитат. */
export function selectionNumbers(text: string) {
  return unquotedParts(text).flatMap((part) =>
    Array.from(
      part.matchAll(
        /(?<![\p{L}\d])(?:(?:перв|втор|четверт|пят|шест|седьм|восьм|девят|десят)(?:ый|ой|ое|ую|ая|ого|ому|ом|ым)|трет(?:ий|ье|ью|ья|ьего|ьей|ьему|ьем|ьим)|\d{1,2}(?:-(?:й|я|е|ю|ый|ой|ий|ая|ое|ую))?)(?![\p{L}\d])/gu,
      ),
      ([value]) =>
        /^\d/u.test(value)
          ? Number.parseInt(value, 10)
          : ordinals.findIndex((prefix) => value.startsWith(prefix)) + 1,
    ),
  );
}
