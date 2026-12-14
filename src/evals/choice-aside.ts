import { groupReplyDecision, groupReplyRequests } from '../core/message-router/group-reply-gate';
import type { LlmRequest, LlmResult } from '../llm/types';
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

type Rating = { subject: boolean; recipient: boolean; continues: boolean; tone: boolean };
type Judgements = ReadonlyMap<string, Rating[]>;
export function blindReplies(
  rows: Trial[],
  cases: ChoiceCase[],
  random: () => number = Math.random,
) {
  const items = rows.flatMap((row) =>
    row.deliveries
      .filter((d) => d.confirmed)
      .map((d) => ({ id: row.id, policy: row.policy, text: d.text })),
  );
  for (let i = items.length - 1; i > 0; i--) {
    const next = Math.floor(random() * (i + 1));
    [items[i], items[next]] = [items[next]!, items[i]!];
  }
  return {
    replies: items.map(({ id, text }, index) => {
      const { quote, current, between } = cases.find((c) => c.id === id)!.input;
      return {
        index,
        conversation: [quote, ...between, current].map((m) => ({
          name: m.authorName,
          text: m.text,
        })),
        text,
      };
    }),
    key: items.map(({ id, policy }, index) => ({ index, id, policy })),
  };
}

export function compareOutcomes(rows: Trial[], policy: Policy, judgements: Judgements = new Map()) {
  const own = rows.filter((r) => r.policy === policy);
  const current = rows.filter((r) => r.policy === 'current');
  const baseline = new Map(current.map((r) => [r.id, r]));
  const count = (group: Trial['group']) => own.filter((r) => r.group === group).length;
  const assessed = (r: Trial) => !['local', 'incomplete', 'unmeasured', 'budget'].includes(r.stage);
  const delivered = (r: Trial) => r.deliveries.filter((d) => d.confirmed);
  const voted = (r: Trial) => judgements.get(r.policy + '/' + r.id) ?? [];
  const wrong = (r: Trial) =>
    delivered(r).some((d) => d.recipient !== 'current') || voted(r).some((v) => !v.recipient);
  const good = (r: Trial) =>
    delivered(r).length === 1 &&
    !wrong(r) &&
    voted(r).length > 0 &&
    voted(r).every((v) => v.subject && v.continues && v.tone);
  const extras = own.filter((r) => r.group === 'negative' && delivered(r).length);
  const added = extras.filter((r) => !baseline.has(r.id) || !delivered(baseline.get(r.id)!).length);
  const missed = own.filter((r) => r.group !== 'negative' && !delivered(r).length);
  const lost = own.filter(
    (r) => r.group === 'old' && baseline.has(r.id) && good(baseline.get(r.id)!) && !good(r),
  );
  const complete =
    [...own, ...current].every((r) => r.origin === 'measured') &&
    own.length === 190 &&
    current.length === 190 &&
    baseline.size === 190 &&
    new Set(own.map((r) => r.id)).size === 190 &&
    count('old') === 30 &&
    count('new') === 20 &&
    count('negative') === 140 &&
    own.every((r) => baseline.get(r.id)?.group === r.group) &&
    [...own, ...current].every(
      (r) =>
        ['local', 'silence', 'delivered'].includes(r.stage) &&
        (r.stage === 'delivered') === !!delivered(r).length &&
        (!delivered(r).length || voted(r).length > 0),
    );
  const relevant = own.filter((r) => r.group === 'new' && good(r)).length;
  const duplicates = own.reduce((n, r) => n + Math.max(0, delivered(r).length - 1), 0);
  function costs(input: Trial[]) {
    const times = input.map((r) => r.elapsedMs).sort((a, b) => a - b);
    const mid = times.length >> 1;
    return {
      count: input.length,
      medianMs: times.length ? (times[mid]! + times[(times.length - 1) >> 1]!) / 2 : null,
      estimate: input.reduce((n, r) => n + r.estimate, 0),
      usage: input
        .filter((r) => r.usage)
        .reduce((n, r) => n + (r.usage!.input ?? 0) + (r.usage!.output ?? 0), 0),
    };
  }
  return {
    policy,
    old: count('old'),
    new: count('new'),
    negative: count('negative'),
    relevant,
    missed: missed.length,
    extras: extras.length,
    added: added.map((r) => r.id),
    lost: lost.map((r) => r.id),
    wrong: own.filter(wrong).length,
    duplicates,
    all: costs(own),
    assessed: costs(own.filter(assessed)),
    admitted: costs(own.filter((r) => r.estimate > 0)),
    stage: Object.fromEntries(
      [...new Set(own.map((r) => r.stage))].map((s) => [
        s,
        own.filter((r) => r.stage === s).length,
      ]),
    ),
    meetsThresholds:
      complete &&
      relevant >= 16 &&
      !lost.length &&
      !added.length &&
      !own.some(wrong) &&
      !duplicates,
  };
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
export function asideRequest(policy: Policy, input: ChoiceWindowFacts) {
  if (!allowChoice(policy, input)) return;
  const { quote, current, between } = input;
  return groupReplyRequests(
    { kind: 'name', forwarded: 0, otherAddress: 0 },
    { quote, current, nearby: [...between].reverse(), followup: true },
    'synthetic-choices',
    AbortSignal.timeout(45000),
  )[0];
}

type Answer = { text: string; recipient: 'current' | 'other'; confirmed: boolean };
type Stage =
  | 'local'
  | 'incomplete'
  | 'unmeasured'
  | 'budget'
  | 'failed'
  | 'silence'
  | 'answer'
  | 'stopped'
  | 'unconfirmed'
  | 'delivered';
export type Trial = {
  id: string;
  group: ChoiceCase['group'];
  policy: Policy;
  stage: Stage;
  estimate: number;
  elapsedMs: number;
  usage: { input: number | null; output: number | null } | null;
  deliveries: Answer[];
  origin: 'local' | 'mock' | 'measured';
};

// Внешних клиентов у этого опыта нет. Возможен изолированный прогон с подменами.
export async function compareAsides(
  cases: ChoiceCase[],
  mock?: {
    assess: (request: LlmRequest) => Promise<LlmResult>;
    limit: number;
    send?: (request: LlmRequest) => Promise<Answer[]>;
  },
) {
  const rows: Trial[] = [];
  for (const policy of policies) {
    let remaining = mock?.limit ?? 0;
    for (const { id, group, input } of cases) {
      const start = performance.now();
      const candidate = asideRequest(policy, input);
      const reserve = candidate ? candidate.input + candidate.request.maxOutputTokens : 0;
      const row: Trial = {
        id,
        group,
        policy,
        stage: 'local',
        origin: mock ? 'mock' : 'local',
        estimate: candidate?.input ?? 0,
        usage: null,
        elapsedMs: 0,
        deliveries: [],
      };
      if (!candidate && allowChoice(policy, input)) row.stage = 'incomplete';
      if (candidate && !mock) row.stage = 'unmeasured';
      if (candidate && mock) {
        if (!Number.isSafeInteger(remaining) || reserve > remaining) row.stage = 'budget';
        else {
          remaining -= reserve;
          const result = await mock.assess(candidate.request).catch(() => null);
          const decision = groupReplyDecision(result);
          row.usage = result && 'usage' in result ? (result.usage ?? null) : null;
          row.stage =
            decision === 'answer' ? 'answer' : decision === 'silence' ? 'silence' : 'failed';
          if (row.stage === 'answer' && mock.send) {
            row.deliveries = await mock.send(candidate.request).catch(() => []);
            row.stage = row.deliveries.some((r) => r.confirmed)
              ? 'delivered'
              : row.deliveries.length
                ? 'unconfirmed'
                : 'stopped';
          }
        }
      }
      row.elapsedMs = performance.now() - start;
      rows.push(row);
    }
  }
  return rows;
}
