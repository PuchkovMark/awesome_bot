const pairedQuotes = /«[^»]*»|„[^“]*“|“[^”]*”|"[^"\n]*"|\x60[^\x60]*\x60/gu;
const quoteLine = /^[^\S\r\n]*>.*$/mu;
const quotePattern = `${pairedQuotes.source}|"[^"]*"|${quoteLine.source}`;

function normalize(text: string) {
  return text.normalize('NFC').toLocaleLowerCase('ru').replaceAll('ё', 'е');
}

export function unquotedText(text: string): string {
  return unquotedParts(text).join(' ');
}

const closing = new Map([
  ['«', '»'],
  ['„', '“'],
  ['“', '”'],
]);

function quoteEnd(text: string, match: RegExpExecArray): number {
  const end = match.index + match[0].length;
  const outer = closing.get(match[0].charAt(0));
  if (!outer) return end;
  const stack = [outer];
  const inner = /“[^“”]*”/uy;
  for (let position = match.index + 1; position < text.length; position++) {
    const mark = text.charAt(position);
    if (mark === stack.at(-1)) {
      // В „…“ знак “ может начинать вложенную пару даже сразу за двоеточием.
      // Если внешняя пара уже “...”, её конец принадлежит внешней цитате.
      inner.lastIndex = position;
      if (mark === '“' && stack.at(-2) !== '”' && inner.test(text)) {
        position = inner.lastIndex - 1;
        continue;
      }
      stack.pop();
      if (!stack.length) return position + 1;
    } else {
      const next = closing.get(mark);
      if (next) stack.push(next);
    }
  }
  return text.length;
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
