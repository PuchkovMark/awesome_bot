const hours =
  'ноль час два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать'.split(' ');
const afterPreposition =
  'нуля часа двух трех четырех пяти шести семи восьми девяти десяти одиннадцати двенадцати'.split(
    ' ',
  );

export function localMinute(argument: string) {
  const text = argument
    .trim()
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/\s+/gu, ' ')
    .replace(/^в /u, '');
  const numeric = /^([01]?\d|2[0-3])(?::([0-5]\d))?$/u.exec(text);
  if (numeric) return Number(numeric[1]) * 60 + Number(numeric[2] ?? 0);
  const spoken = /^(\d{1,2}|[а-я]+)(?: часа| часов)? (утра|дня|вечера|ночи)$/u.exec(text);
  if (!spoken) return;
  const word = spoken[1]!;
  const hour = Number(word) || Math.max(hours.indexOf(word), afterPreposition.indexOf(word));
  if (hour < 1 || hour > 12) return;
  return ((hour % 12) + (['вечера', 'дня'].includes(spoken[2]!) ? 12 : 0)) * 60;
}
