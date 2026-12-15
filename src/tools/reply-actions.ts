import { unquotedParts } from '../core/author-text';
import type { CapabilitySnapshot } from '../contracts/index';

export function shortThanks(text: string) {
  if (text.length > 100 || /[?\r\n]/u.test(text) || unquotedParts(text).length !== 1) return false;
  const bare = text
    .toLocaleLowerCase('ru')
    .replaceAll('ё', 'е')
    .replace(/[,\s!.👏🙂🙏😊❤🌲👍]+/gu, ' ')
    .trim();
  return /^(?:пенек )?(?:спасибо(?: большое| огромное)?|большое спасибо|огромное спасибо|благодарю)(?: тебе)?(?: пенек)?$/u.test(
    bare,
  );
}

export function asksRemoval(text: string) {
  return unquotedParts(text).some(
    (part) =>
      /(?:^|[^\p{L}])(?:сними|убери|удали) (?:свою |твою )?реакцию(?!\p{L})/u.test(part) &&
      !/(?:^|\s)(?:не|если|может|потом)\s/u.test(part),
  );
}

export function availableChoices(snapshot: CapabilitySnapshot, kind: 'reaction' | 'sticker') {
  if (snapshot.support[kind] !== 'supported') return [];
  const choices = (kind === 'reaction' ? snapshot.reactionChoices : snapshot.stickerChoices) ?? [];
  return choices.filter(
    ({ id, label }) =>
      Number.isSafeInteger(id) &&
      id > 0 &&
      typeof label === 'string' &&
      label.trim() !== '' &&
      label.length <= 50 &&
      !/[\p{Cc}\p{Cf}]/u.test(label) &&
      choices.filter((other) => other.label === label || other.id === id).length === 1,
  );
}
