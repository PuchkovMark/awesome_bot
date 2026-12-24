import type { MemoryChange, MemoryEntry } from './memory-evidence';

export const smallTalk =
  /^(?:[+👍]|ок|привет(?: всем)?|здравствуй(?:те)?|спасибо|доброе утро|доброй ночи)[.!, ]*$/iu;

// «Мы вместе с Ирой» в ответе другому человеку не определяет пару.
export const jointStatement =
  /^мы (?:с тобой|вместе(?! с )|напарники|коллеги|одноклассники)(?!\p{L})/iu;

export const addressPreference =
  /^(?:зовите меня|называйте меня|ко мне (?:лучше )?на|обращайтесь ко мне|мне удобнее на (?:ты|вы)(?!\p{L}))/iu;

// Сравниваем целое высказывание. Обязательства, даты и части длинной
// реплики нельзя сворачивать по совпадению отдельных слов.
export function preference(entry: MemoryChange, quote: string) {
  const author = entry.sources.find((s) => s.role === 'author');
  if (
    entry.status !== 'confirmed' ||
    entry.eventTime ||
    entry.text !== quote.trim() ||
    entry.sources.some(
      (s) => s.role === 'participant' || (s.role === 'actor' && s.id !== author?.id),
    )
  )
    return;
  return preferenceText(entry.text);
}

function preferenceText(value: string) {
  const text = value
    .trim()
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .replace(/[.!]+$/u, '');
  if (
    !/^[\p{L} -]+$/u.test(text) ||
    (!addressPreference.test(text) &&
      !/^(?:я (?:люблю|предпочитаю|увлекаюсь)|мне нрав[ия]тся) /u.test(text))
  )
    return;
  if (
    /(?:^| )(?:сегодня|завтра|вчера|сейчас|пока|если|но|только|иногда|и|потом|когда|шучу)(?: |$)/u.test(
      text,
    )
  )
    return;
  return text;
}

// Слова другого человека, отрицание и разовый выбор не доказывают общего интереса.
export function interestKey(text: string) {
  const key = preferenceText(text)?.match(/^(?:я люблю|я увлекаюсь|мне нрав[ия]тся) (.+)$/u)?.[1];
  if (
    !key ||
    /(?:^| )(?:не|ни|его|её|ее|их|тебя|вас|это|тоже|всё|все|такое|то|тебе|нас)(?: |$)/u.test(key)
  )
    return;
  return key;
}

// «Я больше не люблю футбол» не отменяет сказанное ранее про шахматы.
// Если предмет отказа неоднозначен, прежние слова не служат подтверждением.
export function withdrawnInterest(text: string) {
  const normalized = text.trim().toLowerCase().replace(/\s+/gu, ' ');
  const refusal = normalized.match(
    /^(?:(?:я )?(?:больше )?(?:не (?:люблю|увлекаюсь)|разлюбила?)|мне (?:больше )?не нрав[ия]тся) (.+)$/u,
  );
  if (refusal) return interestKey('я люблю ' + refusal[1]) ?? null;
  if (/(?:^| )(?:не (?:люблю|увлекаюсь|нрав[ия]тся)|разлюбила?)(?!\p{L})/u.test(normalized))
    return null;
}

export function commonInterests(first: MemoryEntry[], second: MemoryEntry[]) {
  function interests(entries: MemoryEntry[]) {
    const found = new Map<string, MemoryEntry>();
    for (const entry of entries) {
      const text = preference(entry, entry.evidence ?? entry.text);
      const key = text && interestKey(text);
      if (key && !found.has(key)) found.set(key, entry);
    }
    return found;
  }
  const peers = interests(second);
  const shared: MemoryEntry[] = [];
  for (const [key, entry] of interests(first)) {
    const other = peers.get(key);
    if (other) shared.push(entry, other);
    if (shared.length === 4) break;
  }
  return shared;
}

// Сохраняем порядок выбора внутри каждой группы, не объединяя одноимённых людей.
export function differentAuthors(entries: MemoryEntry[]) {
  const seen = new Set<number>();
  const first: MemoryEntry[] = [];
  const rest: MemoryEntry[] = [];
  for (const entry of entries) {
    const number = entry.people.find((p) => p.role === 'author')?.number;
    if (number == null || !seen.has(number)) first.push(entry);
    else rest.push(entry);
    if (number != null) seen.add(number);
  }
  return [...first, ...rest];
}
