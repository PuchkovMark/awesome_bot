const cases = [
  {
    short: 'Пенёк, мы встречаемся в субботу в одиннадцать?',
    middle:
      'Ирина уже заказала билеты на утреннюю прогулку. В пятницу никто не сможет пойти, поэтому не меняй дату. Нужны ещё три места для тех, кто придёт с детьми.',
    names: ['пенек', 'ирина'],
    dates: ['субботу', 'пятницу'],
    numbers: ['одиннадцать', 'три'],
  },
  {
    short: 'Андрей, не забудь принести две книги в среду.',
    middle:
      'Библиотека открывается рано утром. На восьмое марта читатели подготовили небольшой спектакль. Мы договорились зайти туда после обеда, чтобы всем хватило времени спокойно поговорить.',
    names: ['андрей'],
    dates: ['среду', 'восьмое марта'],
    numbers: ['две'],
  },
  {
    short: 'Пенек, что решили насчёт поездки в пятницу?',
    middle:
      'Мария сказала, что автобус уходит в семь утра. Я не могу так рано, но могу приехать на следующем. Первого мая на дороге обычно очень много машин.',
    names: ['пенек', 'мария'],
    dates: ['пятницу', 'первого мая'],
    numbers: ['семь'],
  },
  {
    short: 'Олег, в воскресенье придут четыре человека.',
    middle:
      'Принеси бумагу, краски и кисточки для всех. Не покупай новую доску, у нас осталась старая. Следующее занятие будет во вторник вечером в большом зале.',
    names: ['олег'],
    dates: ['воскресенье', 'вторник'],
    numbers: ['четыре'],
  },
];
const longEnding =
  'Напоминаю тем, кто присоединился к нам недавно, как пройти от станции. После выхода из автобуса поверните направо и идите прямо до небольшой площади с фонтаном. Оттуда уже видна высокая башня с часами. Вход находится со стороны парка, за зелёными воротами. Если дверь будет закрыта, позвоните в звонок справа от окна. Мы услышим и выйдем вас встретить. Одежду можно оставить в гардеробе. Когда все соберутся, мы вместе обсудим, как лучше распределить обязанности. Если есть вопросы, напишите их заранее в нашу беседу.';

export const corpus = [5, 20, 60].flatMap((seconds) =>
  cases.map(({ short, middle, names, dates, numbers }, index) => ({
    id: seconds + '-' + index,
    seconds,
    text: [short, ...(seconds > 5 ? [middle] : []), ...(seconds === 60 ? [longEnding] : [])].join(
      ' ',
    ),
    dates,
    names,
    numbers,
  })),
);

export const words = (text: string) =>
  text
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('ё', 'е')
    .match(/[\p{L}\p{N}]+/gu) ?? [];
export function wordErrors(reference: string, actual: string) {
  const ref = words(reference);
  const heard = words(actual);
  type Cost = { insert: number; remove: number; replace: number };
  const cost = (c: Cost) => c.insert + c.remove + c.replace;
  let previous: Cost[] = Array.from({ length: heard.length + 1 }, (_, insert) => ({
    insert,
    remove: 0,
    replace: 0,
  }));
  for (const [i, word] of ref.entries()) {
    const current: Cost[] = [{ insert: 0, remove: i + 1, replace: 0 }];
    for (const [j, other] of heard.entries()) {
      const left = current[j]!,
        up = previous[j + 1]!,
        diag = previous[j]!;
      current.push(
        word === other
          ? diag
          : [
              { ...diag, replace: diag.replace + 1 },
              { ...up, remove: up.remove + 1 },
              { ...left, insert: left.insert + 1 },
            ].sort((a, b) => cost(a) - cost(b))[0]!,
      );
    }
    previous = current;
  }
  const last = previous.at(-1)!;
  return { ...last, words: ref.length, errors: cost(last) };
}
