import { unquotedParts } from '../core/author-text';

export function explicit(text: string, kind: 'open' | 'close', replyToPoll = false) {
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
      ).test(part) &&
      ((kind === 'close' && replyToPoll) || /(?<!\p{L})(?:опрос|голосован)/u.test(part))
    );
  });
}

/** Длительность встречи или время одного из вариантов не задают срок принятия голосов. */
export function deadline(text: string, at: number) {
  const timers = unquotedParts(text).flatMap((part) => [
    ...part.matchAll(
      /(?<!\p{L})(?:(?:закрой|закрыть|останови|заверши|завершить|закончи)(?:\s+(?:опрос|голосование|его))?(?:\s+через)?|(?:опрос|голосование)\s+(?:на|до)|(?:таймер|срок(?:ом)?)(?:\s+на)?)(?!\p{L})/gu,
    ),
  ]);
  if (!timers.length) return null;
  if (timers.length !== 1) return 'unclear';
  const timer = timers[0]!;
  const following = timer.input.slice(timer.index + timer[0].length);
  const match =
    /^\s+(?:(\d{1,4}|один|одну|два|две|три)\s+)?(час(?:а|ов)?|минут[уы]?|день|дня|дней)(?!\p{L})/u.exec(
      following,
    );
  if (!match) {
    if (timer[0].endsWith(' на') && /^\s+тему(?!\p{L})/u.test(following)) return null;
    if (
      /^(?:закрой|останови|заверши|закончи)(?:\s+(?:опрос|голосование|его))?$/u.test(timer[0]) &&
      /^\s*(?:сейчас|пожалуйста)?[\s.!]*$/u.test(following) &&
      !/(?:через|завтра|послезавтра|в \d)/u.test(timer.input.slice(0, timer.index))
    )
      return null;
    return 'unclear';
  }
  if (timer[0].endsWith(' до')) return 'unclear';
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
  const normalized = options.map(fold);
  if (new Set(normalized).size !== options.length) return false;
  const source = fold(text);
  let at = 0;
  for (const [index, option] of normalized.entries()) {
    if (!option) return false;
    // «В пятницу, субботу или воскресенье» допускает повтор общего предлога.
    const short = index > 0 && /^в /u.test(normalized[0]!) ? option.replace(/^в /u, '') : option;
    const find = (value: string) => {
      if (!value) return;
      let start = source.indexOf(value, at);
      while (start >= 0) {
        const end = start + value.length;
        if (!(
          (/[\p{L}\d]/u.test(value[0]!) && /[\p{L}\d]/u.test(source[start - 1] ?? '')) ||
          (/[\p{L}\d]/u.test(value.at(-1)!) && /[\p{L}\d]/u.test(source[end] ?? ''))
        ))
          return end;
        start = source.indexOf(value, start + 1);
      }
      return;
    };
    const end = find(option) ?? find(short);
    if (end === undefined) return false;
    at = end;
  }
  return true;
}
