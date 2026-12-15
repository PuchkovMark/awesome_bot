import { unquotedParts } from '../core/author-text';

const time = /(?<![\p{L}\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?![\p{L}\d:])/gu;

/** Сравниваем одну строку расписания. Проверка не зависит от названия события. */
export function scheduleFact(text: string, announcement = false) {
  if (text.length > 1024 || text.match(time)?.length !== 1) return;
  const parts = unquotedParts(text);
  if (announcement && parts.length !== 1) return;
  const plain = parts[0]?.trim() ?? '';
  const match = Array.from(plain.matchAll(time))[0];
  if (!match) return;
  const end = plain.slice(match.index + match[0].length);
  if (announcement ? !/^[.!\s]*$/u.test(end) : !/^(?:[.!]|$)/u.test(end)) return;
  const prefix = plain.slice(0, match.index).trim();
  // Перед строкой организатор может поставить заголовок отдельным предложением.
  const subject = announcement ? prefix.replace(/^[\p{L}-]{1,32}[.!]\s+/u, '') : prefix;
  if (!/^[\p{L}\d][\p{L}\d —–-]{1,119}$/u.test(subject)) return;
  return { subject, time: match[0] };
}

export function correctedTime(text: string, before: string, after: string, challenge: string) {
  const original = scheduleFact(text);
  const supplied = unquotedParts(challenge).flatMap((part) => part.match(time) ?? []);
  if (
    !original ||
    original.time !== before ||
    before === after ||
    supplied.filter((value) => value === after).length !== 1 ||
    supplied.some((value) => value !== before && value !== after)
  )
    return;
  return { ...original, corrected: text.replace(before, after) };
}
