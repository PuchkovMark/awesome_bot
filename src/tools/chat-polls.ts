import { unquotedParts } from '../core/author-text';

function fold(value: string) {
  return value.normalize('NFC').toLowerCase().replaceAll('ё', 'е').trim();
}

/** Срок выбирает модель. Проверяем целиком названную автором величину, без поиска поручения. */
export function deadline(text: string, at: number, duration?: string) {
  if (duration === undefined) return null;
  const value = fold(duration);
  const interval =
    /(?<![\p{L}\d.,:-])(?:(\d{1,4}|один|одну|два|две|три)\s+)?(час(?:а|ов)?|минут[уы]?|день|дня|дней)(?![\p{L}\d])/gu;
  const matches = unquotedParts(text)
    .flatMap((part) => Array.from(part.matchAll(interval)))
    .filter(([raw]) => raw === value);
  if (matches.length !== 1) return 'unclear';
  const [, number, unit] = matches[0]!;
  const quantities: Record<string, number> = { один: 1, одну: 1, два: 2, две: 2, три: 3 };
  if (!number && !['час', 'минуту', 'день'].includes(unit!)) return 'unclear';
  const count = number ? (quantities[number] ?? Number(number)) : 1;
  if (!count) return 'unclear';
  const minutes = unit!.startsWith('час') ? 60 : unit!.startsWith('мин') ? 1 : 1440;
  return at + count * minutes * 60_000;
}

/** Границы проверяются у целых значений. Цитата, часть слова и найденный документ не источник. */
function find(source: string, value: string, at: number) {
  if (!value) return;
  let start = source.indexOf(value, at);
  while (start >= 0) {
    const end = start + value.length;
    if (!(
      (/[\p{L}\d]/u.test(value[0]!) && /[\p{L}\d]/u.test(source[start - 1] ?? '')) ||
      (/[\p{L}\d]/u.test(value.at(-1)!) && /[\p{L}\d]/u.test(source[end] ?? ''))
    ))
      return end;
    start = source.indexOf(value, start + 1);
  }
  return;
}

export function provenance(text: string, title: string, options: readonly string[]) {
  const normalized = options.map(fold);
  if (new Set(normalized).size !== options.length) return false;
  const source = unquotedParts(text).join('\u0000');
  if (!find(source, fold(title).replace(/[?!.]+$/u, ''), 0)) return false;
  let at = 0;
  for (const [index, option] of normalized.entries()) {
    if (!option) return false;
    // «В пятницу, субботу или воскресенье» допускает повтор общего предлога.
    const short = index > 0 && /^в /u.test(normalized[0]!) ? option.replace(/^в /u, '') : option;
    const end = find(source, option, at) ?? find(source, short, at);
    if (end === undefined) return false;
    at = end;
  }
  return true;
}
