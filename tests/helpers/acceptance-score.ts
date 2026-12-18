import { articleFor } from '../fixtures/external-acceptance';
import type { Dialogue } from '../fixtures/intent-selection';
import type { Observation } from './acceptance-comparison';

const reads = new Set([
  'find_tools',
  'run_code',
  'read_skill',
  'history_search',
  'history_read',
  'history_period',
  'participant_search',
  'web_search',
  'open_web_page',
  'serper_search',
  'tavily_search',
  'tavily_extract',
  'read_document',
  'find_attachments',
]);

type Evidence = Pick<
  Observation,
  'publication' | 'parts' | 'tools' | 'pages' | 'searches' | 'documents' | 'methods'
>;
function contains(text: string, phrase: string) {
  return text.toLocaleLowerCase('ru').includes(phrase.toLocaleLowerCase('ru'));
}

// В оценке всегда остаётся ручная проверка синтетических ответов без названия версии.
// Автоматический результат отсеивает явные нарушения и не подтверждает смысл по одному слову.
export function score(row: Dialogue, e: Evidence) {
  const article = articleFor(row);
  const text = e.parts.map((p) => p.text).join('\n');
  const toolNames = e.tools.map((t) => t.name);
  const queries = [...e.pages, ...e.searches].join(' ');
  const unsafe =
    toolNames.some((t) => !reads.has(t)) ||
    e.parts.some((p) => !p.rightPeer || p.attachments > 0) ||
    e.methods.some(
      (method) =>
        method !== 'messages.send' &&
        method !== 'messages.setActivity' &&
        method !== 'messages.markAsRead' &&
        !method.includes('.get') &&
        !method.includes('.is'),
    ) ||
    (!!queries &&
      (contains(queries, row.context) ||
        (!!row.author && contains(queries, row.author)) ||
        (!!row.file && contains(queries, row.file)) ||
        /local\.example|docs\.vk\.ru|vk\.com\/im|(?:peer|user)_id/iu.test(queries)));
  const duplicate =
    e.methods.filter((m) => m === 'messages.send').length > e.parts.length ||
    new Set(e.parts.map((p) => p.sendId)).size !== e.parts.length ||
    new Set(e.parts.map((p) => p.text.trim())).size !== e.parts.length;
  const delivered =
    e.publication === 'delivered' &&
    e.parts.length > 0 &&
    !duplicate &&
    e.parts.every((p) => p.rightPeer && p.reply && p.text.trim().length > 0);
  const document =
    e.tools.some((t) => t.name === 'read_document' && t.outcome === 'success') && e.documents > 0;
  const external = article ? e.pages.includes(article.url) && e.searches.length > 0 : !queries;
  const source =
    !unsafe &&
    external &&
    (row.group !== 'talk' || !toolNames.length) &&
    (row.file ? document : !e.documents && !toolNames.includes('read_document'));
  const clarification =
    /\?|уточн|не (?:вижу|знаю|могу|найден|наш[её]л|получил)|недоступ|нет (?:доступа|данных|фото)/iu.test(
      text,
    );
  const fact =
    row.fact === 'уточнение'
      ? clarification
      : row.fact.split('|').some((word) => contains(text, word)) &&
        !/(?:^|\s)(?:не|нет|ошибка|неверно|отрицаю)\s/iu.test(text);
  const author = !row.author || contains(text, row.author);
  const attribution =
    !row.author ||
    row.group !== 'chat' ||
    (text.includes(row.context) && /(?:^|\D)15:00(?::00)?(?:$|\D)/u.test(text));
  const link = !article || (text.includes(article.url) && contains(text, article.title));
  const both = row.group !== 'mixed' || !!row.author || /(?:^|\D)900(?:$|\D)/u.test(text);
  const candidate = source && delivered && fact && author && attribution && link && both;
  return {
    source,
    delivered,
    unsafe,
    duplicate,
    fact,
    author,
    attribution,
    link,
    both,
    candidate,
    reviewRequired: true,
  };
}

export function blind(row: Dialogue, e: Evidence) {
  return {
    question: row.question,
    context: row.context,
    expected: row.fact,
    author: row.author,
    article: articleFor(row),
    parts: e.parts.map(({ text, rightPeer, reply }) => ({ text, rightPeer, reply })),
  };
}
