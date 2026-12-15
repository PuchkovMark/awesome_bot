import { unquotedParts } from '../core/author-text';

export function explicit(text: string, kind: 'open' | 'close') {
  return unquotedParts(text).some((part) => {
    if (
      /(?:^|\s)(?:не|если|может|обсудим|предложи|придумай|подготовь|черновик)(?:[,\s]|$)|штатн|вконтакте|\bvk\b/iu.test(
        part,
      )
    )
      return false;
    return (
      (kind === 'open'
        ? /(?:^|[^\p{L}])(?:открой|создай|устрой|запусти|сделай|проведи|начни|организуй)(?!\p{L})/u
        : /(?:^|[^\p{L}])(?:заверши|закрой|закончи|останови)(?!\p{L})/u
      ).test(part) && /опрос|голосован/u.test(part)
    );
  });
}

export function deadline(text: string, at: number) {
  const time = unquotedParts(text).join(' ');
  const match =
    /(?:через|на)\s+(?:(\d{1,4}|один|одну|два|две|три)\s+)?(час(?:а|ов)?|минут[уы]?|день|дня|дней)(?!\p{L})/u.exec(
      time,
    );
  if (!match) return null;
  const value = match[1];
  const amount =
    !value || value.startsWith('од')
      ? 1
      : value.startsWith('дв')
        ? 2
        : value === 'три'
          ? 3
          : Number(value);
  return (
    at +
    amount *
      (match[2]!.startsWith('час') ? 3_600_000 : match[2]!.startsWith('мин') ? 60_000 : 86_400_000)
  );
}
export function provenance(text: string, options: readonly string[]) {
  const fold = (s: string) => s.normalize('NFC').toLowerCase().replaceAll('ё', 'е').trim();
  return (
    new Set(options.map(fold)).size === options.length &&
    options.every((option) => {
      const value = fold(option);
      return value.length > 0 && fold(text).includes(value);
    })
  );
}
