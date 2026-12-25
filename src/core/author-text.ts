const pairedQuotes = /«[^»]*»|„[^“]*“|“[^”]*”|"[^"\n]*"|\x60[^\x60]*\x60/gu;
const quoteLine = /^[^\S\r\n]*>.*$/mu;
const quotePattern = `${pairedQuotes.source}|"[^"]*"|${quoteLine.source}`;

function normalize(text: string) {
  return text.normalize('NFC').toLocaleLowerCase('ru').replaceAll('ё', 'е');
}

export function unquotedText(text: string): string {
  return normalize(text).replace(pairedQuotes, ' ');
}

function quoteEnd(text: string, match: RegExpExecArray): number {
  const end = match.index + match[0].length;
  const opening = match[0][0];
  if ((opening !== '«' && opening !== '„' && opening !== '“') || !match[0].includes(opening, 1))
    return end;
  const closing = opening === '«' ? '»' : opening === '„' ? '“' : '”';
  let depth = 1;
  for (let position = match.index + 1; position < text.length; position++) {
    if (text[position] === opening) depth++;
    if (text[position] === closing && --depth === 0) return position + 1;
  }
  return end;
}

/** Каждый участок принадлежит автору, разделённые цитатой участки не склеиваются. */
export function unquotedParts(text: string): readonly string[] {
  return unquotedOriginalParts(normalize(text));
}

/** Сохраняет исходные символы для проверки дословного значения. */
export function unquotedOriginalParts(text: string): readonly string[] {
  const quotes = new RegExp(quotePattern, 'gmu');
  const parts: string[] = [];
  let start = 0;
  for (let match = quotes.exec(text); match; match = quotes.exec(text)) {
    parts.push(text.slice(start, match.index));
    start = quoteEnd(text, match);
    quotes.lastIndex = start;
  }
  parts.push(text.slice(start));
  return parts;
}

/** Только целые строки без цитат. Разрыв помечен, чтобы не склеить части поля. */
export function unquotedLines(text: string): readonly string[] {
  return unquotedOriginalParts(text)
    .join('\0')
    .split(/\r\n?|[\n\u2028\u2029]/u)
    .filter((line) => !line.includes('\0'));
}
