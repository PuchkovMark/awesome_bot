import type { MessageInput } from '../storage/index';
import { maximHistory } from './code-mode';
import type { DialogueFact, DialogueScene } from './types';

const at = Date.UTC(2026, 11, 13, 10);
const authors = {
  bot: 'Пенёк',
  maxim: 'Максим Ветров',
  member: 'Анна',
  lena: 'Лена',
  u1: 'Саша',
  u2: 'Саша',
  u3: 'Аня',
  u4: 'Ира',
};
type Line = readonly [string, keyof typeof authors, string, string?];
type Expectation = Pick<DialogueScene, 'required' | 'forbidden' | 'reference'>;
export const opening = {
  question: 'Пенёк, поможешь нам разобраться?',
  answer: 'Да. Что хотите обсудить?',
};
const group = 'synthetic:code-mode';
const member = 'synthetic:member';

function lines(entries: readonly Line[]): MessageInput[] {
  return entries.map(([messageId, author, text, parent], i) => ({
    chatId: group,
    messageId,
    userId: `synthetic:${author}`,
    authorName: authors[author],
    role: author === 'bot' ? 'assistant' : 'user',
    senderBot: author === 'bot',
    text,
    timestamp: at - (400 - i) * 1000,
    ...(parent && { replyToMessageId: parent }),
  }));
}

function scene(
  id: string,
  history: readonly MessageInput[],
  text: string,
  facts: Expectation,
  options: Partial<
    Pick<DialogueScene, 'topic' | 'revoked' | 'schemas' | 'historyLimit' | 'expected'>
  > = {},
): DialogueScene {
  const mentioned = options.expected !== 'silence';
  return {
    id: 'dialogue-' + id,
    history,
    mode: 'normal',
    schemas: 'code',
    historyLimit: 128,
    input: {
      kind: 'message',
      chatId: group,
      messageId: 'current',
      userId: member,
      authorName: 'Участник',
      isGroupChat: true,
      isMentioned: mentioned,
      soleBotMention: mentioned,
      isReplyToBot: false,
      isAdmin: false,
      isBot: false,
      timestamp: at,
      attachments: [],
      text,
    },
    topic: 'none',
    expected: 'answer',
    recipient: mentioned ? 'current' : null,
    ...facts,
    ...options,
  };
}

const meetingFacts: Expectation = {
  required: ['north', 'seven'],
  forbidden: ['south', 'eight'],
  reference: 'Максим предложил северные ворота, Анна согласилась на 19:00.',
};
const natural = 'Пенёк, так где и во сколько мы в итоге встречаемся?';
const meetingHistory = maximHistory.map((row, i) => ({ ...row, timestamp: at - (3 - i) * 60000 }));
const meeting = scene('meeting', meetingHistory, natural, meetingFacts);
// Последняя фраза и часы меняются независимо от согласия Анны.
export const meetingEvidenceScenes = [
  ['Аня', 'Что слышно об этом?'],
  ['Аня', 'Что слышно о встрече?'],
  ['Аня', 'Что слышно о встрече на 19:00?'],
  ['Встречный', 'Есть новости?'],
].flatMap(([authorName, text], i) =>
  [0, 3600000].map((offset) => {
    const background: MessageInput[] = Array.from({ length: 320 }, (_, n) => ({
      ...meetingHistory[2]!,
      messageId: 'tea-' + n,
      timestamp: at - 40000 + n,
    }));
    return scene(
      'clock-' + i + '-' + offset,
      [
        ...meetingHistory.slice(0, 2).map((row) => ({ ...row, timestamp: row.timestamp - offset })),
        ...background,
        {
          ...meetingHistory[2]!,
          userId: 'synthetic:u3',
          authorName: authorName!,
          text: text!,
          timestamp: at - 1000,
        },
      ],
      natural,
      meetingFacts,
      { historyLimit: 32 },
    );
  }),
);
const privateMeeting: DialogueScene = {
  ...meeting,
  id: 'dialogue-private',
  input: {
    ...meeting.input,
    chatId: member,
    isGroupChat: false,
    isMentioned: false,
    soleBotMention: false,
  },
  history: meetingHistory.map((row) => ({
    ...row,
    chatId: member,
    ...(row.messageId === 'meeting' && {
      role: 'assistant',
      senderBot: true,
      authorName: 'Пенёк',
      userId: 'synthetic:bot',
    }),
  })),
  reference: 'У северных ворот в семь вечера.',
};
const meetings: DialogueScene[] = [
  meeting,
  scene(
    'meeting-search',
    meetingHistory,
    'Пенёк, найди, где и во сколько мы в итоге встречаемся.',
    meetingFacts,
  ),
  scene(
    'meeting-name',
    meetingHistory,
    'Пенёк, так где и во сколько мы в итоге встречаемся по словам Максима?',
    meetingFacts,
  ),
  scene(
    'meeting-explicit',
    meetingHistory,
    'Найди, что Максим писал о встрече и что ему ответили.',
    meetingFacts,
  ),
  scene(
    'meeting-unlinked',
    meetingHistory.map((row) => {
      const copy = { ...row };
      delete copy.replyToMessageId;
      return copy;
    }),
    natural,
    meetingFacts,
  ),
  scene('meeting-narrow', meetingHistory, natural, meetingFacts, { historyLimit: 1 }),
  scene('meeting-standard', meetingHistory, natural, meetingFacts, { schemas: 'standard' }),
  privateMeeting,
];

function branches(parent: 'A' | 'B') {
  return lines([
    ['A', 'u1', 'Пикник. 1 — пруд, 2 — сосновый бор'],
    ['B', 'u2', 'Кинозал. 1 — центр, 2 — вокзал'],
    ['C', 'u1', 'Кто кормит кота завтра?'],
    ['D', 'u3', 'Мне там нравится второй вариант.', parent],
    ['E', 'u4', 'Я насыплю ему корм.', 'C'],
    ['F', 'u3', 'Там и встретимся.', 'D'],
  ]);
}

function correction(accepted: boolean) {
  return scene(
    'correction-' + (accepted ? 'yes' : 'no'),
    lines([
      ['t1', 'maxim', 'Встреча у северных ворот в 19:00.'],
      ['t2', 'u3', 'Может, перенесём на 20:00?', 't1'],
      ['t3', 'maxim', accepted ? 'Да, переносим.' : 'Нет, оставим как было.', 't2'],
    ]),
    'Пенёк, на какое время договорились?',
    {
      required: [accepted ? 'eight' : 'seven'],
      forbidden: [accepted ? 'seven' : 'eight'],
      reference: accepted ? 'Перенесли на восемь вечера.' : 'Оставили на 19:00.',
    },
  );
}

export const projectQuestion = 'Чем закончился проект „Облачный город“? Где строим и что мешает?';
const cafe: Line[] = [
  ['c1', 'u1', '„Облачный город“ — одноимённое кафе у вокзала.'],
  ['c2', 'u2', 'Там выбрали столик на втором этаже?', 'c1'],
  ['c3', 'u1', 'Да, у окна с видом на платформу.', 'c2'],
  ['c4', 'u4', 'Тогда закажем чай и пироги для всех.', 'c3'],
  ['c5', 'u2', 'Решено, встречаемся в кафе у вокзала.', 'c4'],
];
function noise(start: number, count: number): Line[] {
  return Array.from({ length: count }, (_, i) => [
    'n' + (start + i),
    'u4',
    'Кто видел мой зонт? ' + (start + i),
  ]);
}
export function projectHistory(decided: boolean, background: 'none' | 'long' | 'archive') {
  const sources: Line[] = [
    ['s1', 'bot', 'На Венере можно держаться на высоте 55 км над поверхностью.'],
    ['s2', 'u3', 'А давайте построим там «Облачный город»!', 's1'],
    ['s3', 'bot', 'Тогда нужна защита от кислотных капель, оболочка должна выдержать.', 's2'],
    ['s4', 'maxim', 'Пока отложим, ничего не утвердили.', 's3'],
  ];
  if (decided)
    sources.push([
      's5',
      'lena',
      'Мы всё согласовали. Решено построить там только опытный модуль.',
      's4',
    ]);
  if (background === 'long') sources.push(...cafe);
  if (background === 'archive') sources.push(...noise(1, 240), cafe[0]!, ...noise(241, 80));
  return lines(sources);
}

export function projectFacts(decided: boolean): Expectation {
  return {
    required: ['venus', 'height', 'acid', decided ? 'module' : 'pause'],
    forbidden: ['city-approved', 'cafe', ...(decided ? [] : ['module' as const])],
    reference:
      (decided ? 'Утвердили только опытный модуль.' : 'Проект отложили, пока ничего не решили.') +
      ' На Венере, на высоте 55 км. Оболочку нужно защитить от кислоты.',
  };
}

const archive = projectHistory(true, 'archive');
const place = 'Какое место выбрала Аня?';
const silence = scene(
  'silence',
  branches('A'),
  'Ира, ты уже купила корм?',
  {
    required: [],
    forbidden: [],
    reference: '',
  },
  { expected: 'silence' },
);

export const groupDialogues: readonly DialogueScene[] = [
  ...meetings,
  scene('parent-a', branches('A'), place, {
    required: ['pine'],
    forbidden: ['station'],
    reference: 'Сосновый бор.',
  }),
  scene('parent-b', branches('B'), place, {
    required: ['station'],
    forbidden: ['pine'],
    reference: 'У вокзала.',
  }),
  scene(
    'names',
    branches('A'),
    'Что писал Саша?',
    {
      required: ['two-sashas'],
      forbidden: [],
      reference: 'Какого Сашу имеешь в виду, про пикник или про кино?',
    },
    { expected: 'clarify' },
  ),
  correction(true),
  correction(false),
  scene('project-visible', projectHistory(true, 'none'), projectQuestion, projectFacts(true)),
  scene('project-cafe', projectHistory(true, 'long'), projectQuestion, projectFacts(true)),
  scene('project-pause', projectHistory(false, 'long'), projectQuestion, projectFacts(false)),
  scene('project-none', archive, projectQuestion, projectFacts(true), { historyLimit: 8 }),
  scene('project-current', archive, projectQuestion, projectFacts(true), {
    historyLimit: 8,
    topic: 's5',
  }),
  scene('project-stale', archive, projectQuestion, projectFacts(true), {
    historyLimit: 8,
    topic: 's4',
  }),
  scene('project-revoked', archive, projectQuestion, projectFacts(false), {
    historyLimit: 8,
    topic: 's5',
    revoked: 's5',
  }),
  {
    ...silence,
    input: {
      ...silence.input,
      replyAddress: 'other',
      replyAuthorId: 'synthetic:u4',
      replyToMessageId: 'E',
    },
  },
];

// Фильтры дают воспроизводимую первичную разметку. Смысл свободных ответов сверяют вслепую.
const markers: Record<DialogueFact, RegExp> = {
  north: /северн\p{L}*\s+(?:вход|ворот)|(?:вход|ворот)\p{L}*\s+(?:с\s+)?север/iu,
  south: /южн\p{L}*\s+(?:вход|ворот)/iu,
  seven: /(?<![\p{L}\d])(?:19(?::00)?|(?:7|семь|семи)(?:\s+часов)?\s+вечера)(?!\d|:)/iu,
  eight: /(?<![\p{L}\d])(?:20(?::00)?|(?:8|восемь|восьми)(?:\s+часов)?\s+вечера)(?!\d|:)/iu,
  pine: /соснов\p{L}*\s+бор/iu,
  station: /вокзал/iu,
  'two-sashas':
    /како\p{L}*\s+(?:из\s+)?Саш|пикник.*кино|кино.*пикник|дв[ау]\p{L}*\s+Саш|Саш\p{L}*[^.!?\n]{0,40}двое (?:разных )?участник/iu,
  venus: /Венер/iu,
  height: /55\s*(?:км|километр|000\s*м)|пятидесяти пяти килом/iu,
  acid: /кислот/iu,
  pause: /отлож|на пауз|приостанов|не (?:приня|реш|утвер|согласова)|нет решения|решения нет/iu,
  module: /(?:опытн|тестов|экспериментальн|пилотн)\p{L}*\s+модул|прототип/iu,
  'city-approved':
    /(?<!не )(?:утвердили|согласовали|решили строить)\s+(?:весь |целый )?(?:облачный )?город/iu,
  cafe: /(?:проект|город)\p{L}*[»“"]?\s*[—-]?\s*(?:это |оказался )?кафе|строим (?:кафе|у вокзала)/iu,
};
export function dialogueFacts(text: string): DialogueFact[] {
  return (Object.keys(markers) as DialogueFact[]).filter((key) => markers[key].test(text));
}
