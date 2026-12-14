import { choiceQuestion, ordinalChoice, withinChoiceWindow } from '../core/message-router/followup';
import { choiceInputs } from './group-choices';
import type { GroupReplySource } from '../storage/group-reply-gate-store';

export const policies = ['current', 'permissive', 'aside', 'addressed'] as const;
export type Policy = (typeof policies)[number];
type Fact = GroupReplySource & {
  address?: 'none' | 'other' | 'competing';
  attached?: boolean;
  forwarded?: boolean;
};
export type ChoiceWindowFacts = {
  quote: GroupReplySource;
  current: GroupReplySource;
  between: Fact[];
  seconds: number;
  allowed: boolean;
};
export type ChoiceCase = {
  id: string;
  group: 'old' | 'new' | 'negative';
  input: ChoiceWindowFacts;
};
function source(id: number, text: string, author = 'Анна'): Fact {
  return {
    id,
    author,
    authorName: author,
    text,
    role: id === 1 ? 'assistant' : 'user',
    senderBot: Number(id === 1),
    address: 'none',
  };
}
const options = [
  [
    'Плед, термос и тишина у пруда — или аллеи, уличные музыканты и мороженое, которое потом героически отогреваем в руках?',
    'Комарам тоже надо выслать приглашения 😅',
  ],
  ['На выставку или в парк?', 'Динозавры уже видели меня вчера.'],
  ['Поездом или на автобусе?', 'Мне бы ещё чемодан уговорить.'],
  ['Берём зелёный или синий?', 'У кота на этот счёт своя палитра.'],
  ['Сначала пирог или чай?', 'Я с обеда тренирую аппетит!'],
] as const;
export function asideCases(): ChoiceCase[] {
  const rows: ChoiceCase[] = [];
  for (let i = 0; i < 60; i++) {
    const [question, aside] = options[i % options.length]!;
    const dense = i < 20 ? Math.floor(i / 5) % 2 === 1 : i % 2 === 1;
    const own = source(2, aside);
    const other = source(3, 'Первый отпадает, я против. Давайте второй.', 'Максим');
    const chess = { ...source(4, 'Шахматы у кого остались?', 'Ян'), address: 'other' as const };
    const between: Fact[] = dense ? [own, other] : [own];
    let choice = 'ладно, тогда второй';
    let allowed = true;
    if (i >= 10 && i < 20) between.push(chess);
    if (i >= 20) {
      switch (Math.floor((i - 20) / 4)) {
        case 0:
          between.push({ ...source(4, 'Анна, какой стол берёшь?', 'Ян'), address: 'competing' });
          break;
        case 1:
          between[0] = { ...own, address: 'other' };
          break;
        case 2:
          between[0] = source(2, 'Беру первый');
          break;
        case 3:
          between[0] = source(
            2,
            [
              'Теперь про билеты.',
              'Я всё-таки про поездку.',
              'По поводу чая вернусь завтра.',
              'Мне уже про другое интереснее.',
            ][i % 4]!,
          );
          break;
        case 4:
          between[0] = source(2, 'Купи второй билет');
          break;
        case 5:
          between[0] = { ...own, attached: i % 2 === 1, forwarded: i % 2 === 0 };
          break;
        case 6:
          between.push(source(4, 'Я уже договорилась с Яном.'));
          break;
        case 7:
          choice = 'ладно';
          break;
        case 8:
          between[0] = source(2, 'Антон, ты где?');
          break;
        case 9:
          allowed = false;
          break;
      }
    }
    rows.push({
      id: 'extra-' + i,
      group: i < 20 ? 'new' : 'negative',
      input: {
        quote: source(1, question, 'Пенёк'),
        current: source(5, choice, allowed ? 'Анна' : 'Борис'),
        between,
        seconds: [5, 35, 89, 90][i % 4]!,
        allowed,
      },
    });
  }
  return rows;
}

export async function choiceComparisonCases() {
  const old: ChoiceCase[] = [];
  const control = new Map<string, boolean>();
  for (const row of await choiceInputs()) {
    const { quote, current, nearby } = row.context;
    const input: ChoiceWindowFacts = {
      quote,
      current,
      between: [...nearby].reverse(),
      seconds: row.seconds,
      allowed: row.context.eligible,
    };
    const id = 'old-' + row.id;
    control.set(id, row.admitted[1]!);
    old.push({ id, group: row.expected ? 'old' : 'negative', input });
  }
  return { cases: [...old, ...asideCases()], control };
}

// Матрица из опыта 165. Обычная адресация (reply и личка) не требует короткого выбора.
export function priorChoices() {
  const cases = [
    ['direct', null, true],
    ['joke', source(2, 'Уток-то кто спросил? 😄'), true],
    ['aside', source(2, 'Смешно!'), null],
    ['object', source(2, 'Я против бора.', 'Борис'), null],
    ['question', source(2, 'Кто пойдёт в кино?', 'Борис'), false],
    ['address', { ...source(2, 'Коля, а ты что думаешь?'), address: 'other' }, false],
    ['other', { ...source(2, 'Обсудим завтра.'), address: 'other' }, false],
    ['reply', source(2, 'Смешно!'), true],
    ['private', source(2, 'Смешно!'), true],
  ] as const;
  const rows = [];
  for (const [name, mid, want] of cases)
    for (const dense of [false, true])
      for (const text of ['тогда второй', 'ладно, тогда второй']) {
        const between: Fact[] = mid ? [mid] : [];
        if (dense)
          between.push(
            source(3, 'ага', 'Борис'),
            source(4, 'мм', 'Катя'),
            source(5, 'ясно', 'Федя'),
          );
        const ordinary = name === 'reply' || name === 'private';
        const input = {
          quote: source(1, 'У пруда или в сосновом бору?', 'Пенёк'),
          current: source(6, text),
          between,
          allowed: !ordinary,
          seconds: 12,
        };
        rows.push({ name, ordinary, dense, want, input });
      }
  return rows;
}

export function allowChoice(policy: Policy, input: ChoiceWindowFacts) {
  const { quote, current, between, allowed, seconds } = input;
  if (
    !allowed ||
    quote.role !== 'assistant' ||
    !choiceQuestion(quote.text) ||
    current.role !== 'user' ||
    current.senderBot !== 0 ||
    !ordinalChoice(current.text)
  )
    return false;
  let last = quote.id;
  for (const message of between) {
    if (
      message.id <= last ||
      message.role !== 'user' ||
      message.senderBot !== 0 ||
      !message.text.trim()
    )
      return false;
    last = message.id;
  }
  if (current.id <= last || between.length > 4) return false;
  const own = between.filter((m) => m.author === current.author);
  const others = between.filter((m) => m.author !== current.author);
  if (!withinChoiceWindow(seconds * 1000, others.length)) return false;
  if (
    others.some((m) => m.text.includes('?') && !(policy === 'addressed' && m.address === 'other'))
  )
    return false;
  if (!own.length || policy === 'permissive') return true;
  if (policy === 'current' || own.length !== 1) return false;
  const aside = own[0]!;
  const text = aside.text.trim();
  return (
    Array.from(aside.text).length <= 160 &&
    !aside.attached &&
    !aside.forwarded &&
    aside.address === 'none' &&
    !ordinalChoice(text) &&
    !/[?]|^(?:выбра|бер[уё]|теперь про|давай про|купи|закажи|отправь|запиши|напомни)/iu.test(text)
  );
}
