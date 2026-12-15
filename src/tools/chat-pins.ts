import { unquotedParts } from '../core/author-text';
export function requestedPin(text: string, operation: 'pin' | 'unpin') {
  return unquotedParts(text).some((part) => {
    if (/(?:^|\s)(?:не|может|если|подтверди)(?:\s|,|$)/u.test(part)) return false;
    const pin = /(?:^|[^\p{L}])(?:закрепи|закрепите|прикрепи в закреп)(?!\p{L})/u.test(part);
    const unpin = /(?:^|[^\p{L}])(?:открепи|открепите|сними закреп|убери закреп)(?!\p{L})/u.test(
      part,
    );
    return operation === 'pin' ? pin && !unpin : unpin && !pin;
  });
}
export function pinDescription(
  source: { authorName: string; role: string; timestamp: number; text: string },
  timezone: string,
) {
  const at = new Intl.DateTimeFormat('ru-RU', {
    timeZone: timezone,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(source.timestamp);
  const title = source.role === 'assistant' ? 'Пенёк' : source.authorName || 'Участник';
  const excerpt = Array.from(source.text.replace(/\s+/gu, ' ').trim()).slice(0, 180).join('');
  return title.slice(0, 70) + ', ' + at + ' — «' + (excerpt || 'вложение без подписи') + '»';
}
