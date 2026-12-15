import type { IncomingMessage } from '../../contracts/index';

export type TopicForgetIntent =
  { kind: 'none' } | { kind: 'unclear' } | { kind: 'request'; title: string };

export function topicTitleKey(title: string): string {
  return title.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru');
}

// Подтверждение удаления — отдельная команда целиком. В обычной речи слова
// о теме не блокируют каталог и никогда не разрешают удаление.
const command = /^(?:пен[её]к,? )?\/забудь(?: |$)/u;
const target = /^тему (?:«([^«»]+)»|„([^„“]+)“|“([^“”]+)”|"([^"]+)")[.!]?$/u;

export function topicForgetIntent(text: string): TopicForgetIntent {
  const phrase = topicTitleKey(text);
  const prefix = command.exec(phrase);
  if (!prefix) return { kind: 'none' };
  if (text.length > 512 || /[\r\n\u2028\u2029]/u.test(text)) return { kind: 'unclear' };
  const title = target.exec(phrase.slice(prefix[0].length))?.slice(1).find(Boolean)?.trim();
  return title && title.length <= 100 ? { kind: 'request', title } : { kind: 'unclear' };
}

// Проверяется при приёме, пока доступны признаки адресации и пересылки.
export function ambiguousForgetSource(message: IncomingMessage): boolean {
  return (
    !!(
      message.hasForwarded ||
      message.hasOtherAddress ||
      (message.literalText !== undefined && !message.literalText.trimEnd().endsWith(message.text))
    ) && topicForgetIntent(message.text).kind === 'request'
  );
}
