import type { IncomingMessage } from '../../contracts/index';
import { unquotedParts } from '../author-text';

const say = /^\/скажи(?:\s+([\s\S]*))?$/iu;
const voiceName = /(?:^|[^\p{L}\p{N}_])пен[её]к(?=$|[^\p{L}\p{N}_])/iu;
const voiceAnswer =
  /(?:^|[,!?.:]\s*|^пен[её]к\s+)(?:пожалуйста,?\s+)?ответь\s+(?:мне\s+)?голосом(?=$|[^\p{L}\p{N}_])/iu;

export const sayAction = { action: 'speech.say', minimumRole: 'member' } as const;

export function sayWords(text: string): string | undefined {
  const match = say.exec(text.trim());
  return match ? (match[1] ?? '') : undefined;
}

export function recognizesSay(message: IncomingMessage) {
  return (
    message.isBot === false &&
    !message.hasForwarded &&
    message.attachments.length === 0 &&
    sayWords(message.text) !== undefined
  );
}

export function voiceAddressesName(text: string): boolean {
  return unquotedParts(text).some((part) => voiceName.test(part.normalize('NFC')));
}

export function wantsVoiceAnswer(text: string): boolean {
  return unquotedParts(text).some((part) => voiceAnswer.test(part.trim()));
}

export function voiceRequest(text: string) {
  for (const part of unquotedParts(text)) {
    const request = part.trim().replace(/^(?:пен[её]к[,! ]+)?(?:пожалуйста[, ]+)?/iu, '');
    if (
      /^(?:расшифруй|дай (?:мне )?(?:текст|расшифровку)|переведи в текст)(?=$|[\s,.!?])/iu.test(
        request,
      )
    )
      return 'text';
    if (/^(?:(?:коротко|кратко) )?перескажи(?=$|[\s,.!?])/iu.test(request)) return 'summary';
  }
}
