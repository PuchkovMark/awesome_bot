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
