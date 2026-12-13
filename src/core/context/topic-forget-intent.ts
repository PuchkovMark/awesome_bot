import type { IncomingMessage } from '../../contracts/index';

export type TopicForgetIntent =
  { kind: 'none' } | { kind: 'unclear' } | { kind: 'request'; title: string };

export function topicTitleKey(title: string): string {
  return title.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru');
}

// Кавычки допустимы вокруг одного названия. Удалять цитаты из фразы до проверки нельзя.
const quotedTitle = /^(?:«([^«»]+)»|„([^„“]+)“|“([^“”]+)”|"([^"]+)")$/u;
const command =
  /^(?:пен[её]к,? )?(?:пожалуйста,? )?(?:забудь|удали|сотри)(?:,? пожалуйста,?)? (.+)$/u;
// Отдельно отличаем обсуждение удаления от обычных слов вроде «удалённая работа».
// Эта проверка может запретить изменение, но сама никогда не разрешает его.
const removalVerb =
  /(?<!\p{L})(?:забудь|забыть|забудешь|удали|удалить|удалишь|удалять|удаляй|сотри|стереть|стирай|сотр[её]шь)(?!\p{L})/iu;
const topicOrQuote = /(?<!\p{L})тем(?:у|а|ы|е|ой)(?!\p{L})|[«„“"]/iu;

export function topicForgetIntent(text: string): TopicForgetIntent {
  if (!removalVerb.test(text)) return { kind: 'none' };
  const unclear = { kind: 'unclear' } as const;
  const fallback = topicOrQuote.test(text) ? unclear : ({ kind: 'none' } as const);
  if (text.length > 512 || /[\r\n\u2028\u2029]/u.test(text)) return fallback;
  const phrase = topicTitleKey(text)
    .replace(/[.!]$/u, '')
    .replace(/,? пожалуйста$/u, '');
  const target = command.exec(phrase)?.[1];
  if (!target) return fallback;

  const named = target.startsWith('тему ');
  const value = named ? target.slice('тему '.length) : target;
  const quoted = quotedTitle.exec(value)?.slice(1).find(Boolean);
  if (!named && !quoted) return unclear;
  if (
    !quoted &&
    (!/^[\p{L}\p{N}][\p{L}\p{N} -]*$/u.test(value) ||
      /(?:^| )(?:не|если|или|и|эту|все|всё|её|ее|обе|все-таки)(?: |$)/u.test(value))
  )
    return unclear;
  const title = (quoted ?? value).trim();
  return title && title.length <= 100 ? { kind: 'request', title } : unclear;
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
