import { unquotedParts } from '../author-text';

export function reminderTaskText(source: string, text: string) {
  const trimmed = text.trim();
  const normalized = trimmed.normalize('NFC').toLocaleLowerCase('ru').replaceAll('ё', 'е');
  return unquotedParts(source).some((part) => part.includes(normalized)) ? trimmed : undefined;
}

export function reminderTimeSource(source: string) {
  return unquotedParts(source).join(' ');
}

/** У отмены должен быть номер в собственном тексте того же автора. */
export function reminderNumber(source: string, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  return unquotedParts(source).some((part) =>
    Array.from(part.matchAll(/(?:^|[\s#№])(\d+)(?=$|[\s.!?,])/gu)).some(
      (item) => Number(item[1]) === id,
    ),
  );
}
