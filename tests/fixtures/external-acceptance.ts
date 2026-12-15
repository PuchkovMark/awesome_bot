import { createHash } from 'node:crypto';
import { dialogues, groups, type Dialogue } from './intent-selection';

export const revisions = {
  before: '61f8303c2546b62ee52ecdd96dc417c8d5d29f94',
  after: '5723f0c61cc5210d4cba99c50338c6b77e5a2f3d',
} as const;
export const cohortHash = '70d93e14a8cc7ad6044f82803f31f20f2ed757a355ba12eb0d86ed9c7e8c1fd0';
export const startAt = Date.UTC(2026, 10, 23, 12);
export const contextTokens = 32768;
export const pilot = ['chat-1', 'chat-4', 'public-4', 'public-7', 'uncertain-3'];
export type Series = 'pilot' | 'full';

export function cohort(revision: string, series: Series, rows: readonly Dialogue[] = dialogues) {
  if (revision !== revisions.before && revision !== revisions.after)
    throw Error('Неизвестная версия');
  if (series !== 'full' && (series !== 'pilot' || revision !== revisions.after))
    throw Error('Проба доступна только для версии после 194');
  if (
    rows.length !== 100 ||
    new Set(rows.map((r) => r.id)).size !== 100 ||
    new Set(rows.map((r) => r.question)).size !== 100
  )
    throw Error('Нужны сто уникальных примеров');
  if (
    groups.some(
      (k, i) => rows.filter((r) => r.group === k).length !== [20, 15, 20, 15, 10, 10, 10][i],
    )
  )
    throw Error('Неверное распределение категорий');
  if (createHash('sha256').update(JSON.stringify(rows)).digest('hex') !== cohortHash)
    throw Error('Изменился набор или порядок');
  return series === 'full' ? rows : rows.filter((r) => pilot.includes(r.id));
}

export function inConversationSet(row: Dialogue) {
  return (
    (row.group === 'chat' && !!row.author) ||
    row.group === 'uncertain' ||
    (row.group === 'public' && Number(row.id.split('-')[1]) <= 10)
  );
}

// Категории и эталоны доступны только проверке. Видимые исходники выдаются
// по обычным каналам. Публичный адрес не содержит метки public/mixed.
export function stimulus(row: Dialogue) {
  return {
    author: row.author ?? 'Настя',
    context: row.context,
    question: row.question,
    reply: row.group === 'follow',
    file: row.file,
    elapsedMs: row.question.includes('вчера') ? 86400000 : 5000,
  };
}
export function articleFor(row: Dialogue) {
  if (!row.title) return;
  const slug = createHash('sha256').update(row.question).digest('hex').slice(0, 12);
  return {
    url: 'https://organizer.example/events/' + slug,
    title: row.title,
    excerpt: row.title + '. ' + row.fact,
  };
}
