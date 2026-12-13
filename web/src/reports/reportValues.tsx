import { LiveValue } from '../shared/ui/LiveValue';

const format = new Intl.NumberFormat('ru');
export const count = (value: string | number) =>
  format.format(typeof value === 'number' ? value : BigInt(value));
export const liveCount = (value: string | number) => <LiveValue>{count(value)}</LiveValue>;
export const utc = (at: number, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat('ru', { ...options, timeZone: 'UTC' }).format(at);
export const boundary = (start: number | null, from: number, through: number) =>
  start === null || start > through
    ? 'Нет данных за период'
    : start > from
      ? 'Данные с ' +
        utc(start, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) +
        ' UTC'
      : '';
export function startCovered(at: number | null, through: number) {
  return at !== null && at <= through;
}
