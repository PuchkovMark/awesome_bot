export function localMinute(timeZone: string) {
  const date = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(Date.now());
  return date.replace(' ', 'T');
}
export const futureHint = 'Укажите будущее время в часовом поясе беседы.';
export function pastDeadline(value: string | undefined, zone: string) {
  return !!value && value <= localMinute(zone);
}
export function deadlineLabel(value: string, zone: string) {
  // Значение уже введено в местном времени. Форматируем его без сдвига в пояс устройства.
  const date = new Date(value + ':00Z');
  const day = date.toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return day + ' в ' + value.slice(11, 16) + ' · ' + zone;
}
