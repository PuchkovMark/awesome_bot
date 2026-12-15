/// <reference lib="esnext.temporal"/>
import type { SearchCandidate } from './types';

export type NewsPeriod = 'today' | 'last_24h' | 'since_friday';
export function newsWindow(at: number, zone: string, period?: NewsPeriod) {
  const end = Temporal.Instant.fromEpochMilliseconds(at);
  const date = end.toZonedDateTimeISO(zone);
  const from =
    period === 'today'
      ? date.startOfDay().toInstant()
      : period === 'last_24h'
        ? end.subtract({ hours: 24 })
        : period === 'since_friday'
          ? date
              .subtract({ days: (date.dayOfWeek + 2) % 7 })
              .startOfDay()
              .toInstant()
          : undefined;
  return { from: from?.toString(), through: end.toString(), zone };
}

// Относительную подпись поисковика нельзя принять за дату события. Не угадываем пояс издания.
function absolute(value?: string) {
  if (!value) return;
  try {
    return Temporal.Instant.from(value).toString();
  } catch {
    return;
  }
}
function relevance(value: string | undefined, window: ReturnType<typeof newsWindow>) {
  if (!value) return 'unknown';
  if (Temporal.Instant.compare(value, window.through) > 0) return 'future';
  if (!window.from) return 'unbounded';
  return Temporal.Instant.compare(value, window.from) < 0 ? 'earlier' : 'in_period';
}
export function newsEvidence(item: SearchCandidate, window: ReturnType<typeof newsWindow>) {
  const publication = absolute(item.published);
  const event = absolute(item.eventTime);
  const modified = absolute(item.modified);
  return {
    site: new URL(item.url).hostname,
    publication: relevance(publication, window),
    dateSource: item.dateSource ?? (item.published ? 'provider' : 'unknown'),
    event: relevance(event, window),
    ...(event && { eventTime: event }),
    ...(modified && { modified }),
    ...(item.newsLocation && { location: item.newsLocation }),
  };
}
const normalized = (s: string) =>
  s.normalize('NFKC').toLocaleLowerCase('ru').replace(/\s+/gu, ' ').trim();
// Совпадения одного заголовка недостаточно. Изменение текста, места или даты самого события сохраняем.
export function newsItems<T extends SearchCandidate>(items: readonly T[]) {
  const unique = new Map<string, T>();
  for (const item of items) {
    const key = JSON.stringify([
      normalized(item.title),
      normalized(item.excerpt),
      item.eventTime,
      item.newsLocation,
      item.modified,
    ]);
    const old = unique.get(key);
    const first = absolute(old?.published),
      next = absolute(item.published);
    if (!old || (next && (!first || Temporal.Instant.compare(next, first) < 0)))
      unique.set(key, item);
  }
  return [...unique.values()].sort((a, b) => {
    const aa = absolute(a.modified) ?? absolute(a.published),
      bb = absolute(b.modified) ?? absolute(b.published);
    return aa && bb ? Temporal.Instant.compare(aa, bb) : aa ? -1 : bb ? 1 : 0;
  });
}
