export interface Birthday {
  readonly day: number;
  readonly month: number;
}
export const months =
  'января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ');
const ordinals =
  'первого второго третьего четвертого пятого шестого седьмого восьмого девятого десятого одиннадцатого двенадцатого тринадцатого четырнадцатого пятнадцатого шестнадцатого семнадцатого восемнадцатого девятнадцатого двадцатого'.split(
    ' ',
  );
function ordinal(value: string) {
  if (value === 'тридцатого') return 30;
  if (value === 'тридцать первого') return 31;
  if (value.startsWith('двадцать ')) {
    const last = ordinals.indexOf(value.slice(9)) + 1;
    return last > 0 && last < 10 ? 20 + last : 0;
  }
  return ordinals.indexOf(value) + 1;
}
export function parseBirthday(raw: string): Birthday | undefined {
  const text = raw.toLowerCase().replaceAll('ё', 'е').trim().replace(/\s+/gu, ' ');
  const numeric = /^(\d{1,2})[./-](\d{1,2})(?:[./-](\d{4}))?$/u.exec(text);
  const verbal = /^(\d{1,2}|[а-я ]+) ([а-я]+)(?: (\d{4})(?: года)?)?$/u.exec(text);
  if (!numeric && !verbal) return;
  const day = numeric ? Number(numeric[1]) : Number(verbal![1]) || ordinal(verbal![1]!);
  const month = numeric ? Number(numeric[2]) : months.indexOf(verbal![2]!) + 1;
  const year = Number((numeric ?? verbal)?.[3] ?? 2000);
  if (
    !day ||
    month < 1 ||
    month > 12 ||
    year < 1000 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate()
  )
    return;
  return { day, month };
}
export function resolveBirthday(candidates: readonly Birthday[], override?: Birthday) {
  if (override) return override;
  const initial = candidates[0];
  return initial && candidates.every((x) => x.day === initial.day && x.month === initial.month)
    ? initial
    : undefined;
}
export function birthdayField(field: string) {
  return /^(?:birthday|birthdate|др|дата рождения|день рождения|когда (?:у тебя |твой )?(?:др|день рождения)|число и месяц рождения)[?.!]?$/iu.test(
    field.trim(),
  );
}
export function displayBirthday(date: Birthday) {
  return date.day + ' ' + months[date.month - 1];
}
