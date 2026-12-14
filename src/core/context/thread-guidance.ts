import type { LlmRequest } from '../../llm/types';
import { contextSeparator, estimateRequestInput } from './budget';

interface Row {
  readonly author?: string;
  readonly authorLabel?: string;
  readonly replyTo?: string;
  readonly line?: string;
  readonly bot?: boolean;
}
/** Опирается только на метки уже включённых реплик. Не добавляет авторов из журнала. */
export function threadGuidance(request: LlmRequest, index: number, limit: number) {
  const target = request.messages[index];
  if (target?.role !== 'user' || !target.text) return request;
  const data = JSON.parse(target.text) as {
    history?: Row[];
    current?: { text?: string };
    reply?: Row & { text?: string };
    topicEvidence?: { statements?: Row[] };
  };
  const statements = data.topicEvidence?.statements ?? [];
  if (!Array.isArray(data.history) && !statements.length) return request;
  const question = data.current?.text ?? '';
  const authors = new Map<string, string>();
  let duplicates = false;
  for (const row of [...(data.history ?? []), ...statements]) {
    if (!row.author || !row.authorLabel || row.bot) continue;
    const prior = authors.get(row.author);
    if (prior && prior !== row.authorLabel) duplicates = true;
    authors.set(row.author, row.authorLabel);
  }
  const time = /(?:вчера|сегодня|позавчера)/iu.test(question);
  const choice = /(?:втор(?:ой|ая|ое|ую)|перв(?:ый|ая|ое|ую)|выбра[лн])/iu.test(
    question + ' ' + (data.reply?.text ?? ''),
  );
  if (!time && !duplicates && !choice) return request;
  const rules = [
    duplicates &&
      'Разные authorLabel при одинаковом имени означают тёзок. Цитата reply определяет нужного автора. В ответе на вопрос о его словах говори только о нём, не перечисляй тёзок. Без различающей связи или темы задай ровно один вопрос о предмете разговора без пересказа и без инструментов.',
    (duplicates || choice) &&
      'У выбора проследи replyTo самого выбора до line со списком. Номер относится к варианту именно того списка. Второй человек и второй вариант различаются по вопросу и цитате. Не показывай служебные метки.',
    time &&
      'Отсчитывай местные календарные сутки от даты вопроса. Учитывай доступные отправленные ответы бота. Если нет сведений о нужном дне, прямо скажи об этом.',
  ]
    .filter(Boolean)
    .join(' ');
  const split = request.system.indexOf(contextSeparator);
  const next = {
    ...request,
    system:
      split < 0
        ? request.system + '\n' + rules
        : request.system.slice(0, split) + '\n' + rules + request.system.slice(split),
  };
  return estimateRequestInput(next) <= limit ? next : request;
}
