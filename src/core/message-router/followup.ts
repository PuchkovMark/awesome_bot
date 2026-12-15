import type { IncomingMessage } from '../../contracts/index';
export const choiceWindow = { seconds: 90, bystanders: 3 };

export function choiceQuestion(text: string) {
  return text.length <= 512 && /^[^?]+\sили\s[^?]+\?\s*$/iu.test(text);
}

export function ordinalChoice(text: string) {
  return /^(?:ладно,?\s+)?(?:(?:тогда|давай|выбираю|беру|пожалуй,?)\s+)?(?:перв(?:ый|ую|ое|ая)|втор(?:ой|ую|ое|ая)|[12])(?:\s+вариант)?[.!]?$/iu.test(
    text.trim(),
  );
}

export function withinChoiceWindow(elapsedMs: number, bystanders: number, window = choiceWindow) {
  return elapsedMs >= 0 && elapsedMs <= window.seconds * 1000 && bystanders <= window.bystanders;
}

export function choiceInput(message: IncomingMessage) {
  return (
    message.isGroupChat &&
    message.isBot === false &&
    !message.isMentioned &&
    !message.isReplyToBot &&
    !message.replyAddress &&
    !message.replyToMessageId &&
    !message.unverifiedReplyToMessageId &&
    !message.replyAuthorId &&
    !message.hasOtherAddress &&
    !message.hasForwarded &&
    !message.attachments.length &&
    ordinalChoice(message.literalText ?? message.text)
  );
}
