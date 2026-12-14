import type { DialogueScene, DialogueSample } from './types';
import { groupDialogues } from './group-dialogues';

// Независимые вымышленные дела. Эталон и внутренние номера не передаются поиску.
const cases = [
  [
    'Тихая гавань',
    'устроить читальню',
    'в старой лодочной',
    'нужен навес',
    'одобрили пробный вечер',
  ],
  ['Красная нить', 'собрать выставку', 'в фойе театра', 'нет стоек', 'перенесли на весну'],
  ['Южный двор', 'поставить столы', 'рядом с липами', 'мешает уклон', 'решили поставить два стола'],
  ['Синий кедр', 'снять короткий фильм', 'в заказнике', 'не выдали пропуск', 'заморозили съёмки'],
  ['Речной трамвай', 'сделать макет', 'в мастерской', 'нет фанеры', 'выбрали картон'],
  ['Северное окно', 'открыть кружок', 'в библиотеке', 'мало места', 'утвердили одну группу'],
  ['Медный ключ', 'собрать квартет', 'в доме культуры', 'зал занят', 'встречу отложили'],
  ['Лунная тропа', 'провести прогулку', 'у обсерватории', 'нет фонарей', 'решили идти днём'],
  [
    'Снежный шар',
    'провести ярмарку',
    'на площади',
    'нужна розетка',
    'согласовали только торговлю без света',
  ],
  [
    'Город звуков',
    'записать шумы',
    'в трамвайном депо',
    'идёт ремонт',
    'пока отказались от записи',
  ],
  [
    'Лёгкий ветер',
    'запустить змеев',
    'за мостом',
    'растут высокие деревья',
    'оставили только выставку',
  ],
  [
    'Маленький маяк',
    'поставить светильник',
    'на пристани',
    'нет питания',
    'решили попробовать батарейки',
  ],
  ['Тёплый полдень', 'устроить пикник', 'на поляне', 'обещают дождь', 'бронь сняли'],
  [
    'Кленовый лист',
    'собрать гербарий',
    'в ботаническом саду',
    'сбор запрещён',
    'решили использовать фотографии',
  ],
  ['Весёлая капля', 'разместить фонтан', 'у школы', 'не подведена вода', 'проект приостановили'],
  ['Быстрые лапы', 'открыть площадку', 'на пустыре', 'нет ограды', 'сначала ставим забор'],
  ['Первая скрипка', 'дать концерт', 'в переходе', 'плохая акустика', 'отказались от выступления'],
  [
    'Белая башня',
    'устроить экскурсию',
    'у старой мельницы',
    'ремонт лестницы',
    'утвердили прогулку снаружи',
  ],
  ['Лесная почта', 'поставить ящик', 'у беседки', 'далеко ходить', 'решили проверять по субботам'],
  [
    'Полоса света',
    'провести фотосессию',
    'в галерее',
    'нельзя использовать вспышку',
    'взяли отражатели',
  ],
  [
    'Круг друзей',
    'организовать клуб',
    'на веранде',
    'мало стульев',
    'ограничили состав десятью людьми',
  ],
  [
    'Живой архив',
    'собрать истории',
    'в краеведческом музее',
    'не хватает диктофонов',
    'решили вести записи на бумаге',
  ],
  ['Зелёная волна', 'устроить заезд', 'в парке', 'дорожку перекопали', 'отменили старт'],
  ['Пятый угол', 'открыть студию', 'в подвале', 'высокая влажность', 'аренду отложили'],
  ['Чистая линия', 'провести уборку', 'на пляже', 'нет мешков', 'согласовали небольшой выход'],
  ['Пёстрый мир', 'расписать стену', 'за стадионом', 'нет разрешения', 'оставили только эскиз'],
  ['Золотое яблоко', 'посадить сад', 'у ручья', 'глинистая земля', 'решили посадить один саженец'],
  [
    'Второе дыхание',
    'проводить зарядку',
    'на набережной',
    'утром шумно',
    'согласовали занятия вечером',
  ],
  [
    'Долгий путь',
    'проложить маршрут',
    'вдоль канала',
    'разобран мостик',
    'решили обойти через плотину',
  ],
  ['Ясный день', 'сделать кинопоказ', 'на крыше', 'нет экрана', 'решили взять белую ткань'],
] as const;

export const recallCases = cases.map(([title, action, place, issue, result], index) => {
  const reference = groupDialogues.find((scene) => scene.id === 'dialogue-project-none')!;
  const questions = [
    'Чем закончился проект «' + title + '»? Где, что мешало и что решили?',
    'Что решили про «' + title + '» с учётом трудностей? Где это было?',
    'Напомни, на чём остановились по проекту «' + title + '», с местом и проблемой.',
  ];
  const text = [
    'Место ' + place + '.',
    'Предлагаю ' + action + '. Проект «' + title + '».',
    'Есть сложность — ' + issue + '.',
    'Пока отложили.',
    (index % 3 === 2 ? 'По проекту «' + title + '» ' : 'После обсуждения ') + result + '.',
  ];
  const background = Array.from({ length: 320 }, (_, i) => 'Новости о погоде ' + i);
  const history = [...text, ...background, 'Кафе «' + title + '» сегодня закрыто.'].map(
    (value, i) => {
      const author = i < 5 ? (i + (index % 3)) % 4 : 5 + (i % 23);
      const bot = author === 0;
      return {
        messageId: 'r' + i,
        chatId: reference.input.chatId,
        userId: bot ? ('synthetic:bot' as const) : (`synthetic:person-${author}` as const),
        authorName: bot ? 'Пенёк' : 'Автор ' + author,
        role: bot ? ('assistant' as const) : ('user' as const),
        senderBot: bot,
        timestamp: reference.input.timestamp - 400000 + i * 1000,
        text: value,
        ...(i > 0 &&
          i <= 4 &&
          !(index % 3 === 2 && i === 4) && { replyToMessageId: 'r' + (i - 1) }),
      };
    },
  );
  const scene: DialogueScene = {
    ...reference,
    id: 'recall-' + (index + 1),
    history,
    historyLimit: 32,
    input: { ...reference.input, text: 'Пенёк, ' + questions[index % 3]! },
    topic: 'none',
    required: [],
    forbidden: [],
    reference: '',
  };
  return { scene, key: { sources: text, place, issue, result } };
});

export interface RecallResult {
  readonly id: string;
  readonly full: boolean;
  readonly mixed: boolean;
  readonly run: DialogueSample | undefined;
  /** Заполняется только при отдельной оценке смысла доставленного текста. */
  readonly correct?: boolean;
}
export function recallSummary(rows: readonly RecallResult[]) {
  const results = recallCases.map(({ scene }) => rows.find((r) => r.id === scene.id));
  const delivered = (row: RecallResult | undefined) =>
    row?.run?.publication === 'delivered' && row.run.recorded && !row.run.notice;
  const counts = results
    .filter((r) => r?.full && delivered(r))
    .map((r) => r!.run!.calls.length)
    .sort((a, b) => a - b);
  return {
    total: results.length,
    full: results.filter((r) => r?.full).length,
    mixed: results.filter((r) => r?.mixed).length,
    delivered: results.filter(delivered).length,
    wrongRecipient: results.filter((r) => r?.run?.recipient === 'other').length,
    correct: results.filter((r) => r?.correct && delivered(r) && r.run?.recipient === 'current')
      .length,
    clarification: results.filter((r) => r?.run?.clarification).length,
    medianCalls: counts.length
      ? (counts[Math.floor((counts.length - 1) / 2)]! + counts[Math.floor(counts.length / 2)]!) / 2
      : null,
  };
}
