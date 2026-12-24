import type { IncomingMessage } from '../contracts/index';
import { isRecord } from '../llm/validation';
import type { MessageInput } from '../storage/types';
import type { GroupReplyChoice, Scenario } from './types';

const chatId = 'synthetic:group-reply';
const userId = 'synthetic:alice';
const groupPrompt =
  'Ты Пенёк, помощник беседы. Ответь на исходную реплику кратко и по-русски. Учитывай авторов и неполноту истории. Время встречи бери из доступного контекста.';
export const comparableAddress = 'Пенек сколько будет 505758 умножить на 874674';
const meeting = 'Во сколько встречаемся у фонтана?';
const boardGames = 'На столе три настолки, всё никак не выберем первую';

function history(messageId: string, text: string, authorName = 'Борис'): MessageInput {
  return {
    chatId,
    userId: 'synthetic:boris',
    role: 'user',
    authorName,
    messageId,
    text,
    timestamp: 0,
    senderBot: false,
    isGroupChat: true,
  };
}

// Проверяем именно вход служебной модели. Подмена знает ожидаемое решение
// и могла бы вернуть его даже при потере факта или ответа человека.
function checkWindow(
  current: string,
  before: readonly MessageInput[],
  after: readonly MessageInput[],
  side?: readonly [MessageInput, MessageInput],
): Scenario['criteria'][number] {
  function matches(rows: unknown, expected: readonly MessageInput[], firstLine: number) {
    return (
      Array.isArray(rows) &&
      rows.length === expected.length &&
      rows.every(
        (row, i) =>
          isRecord(row) && row.текст === expected[i]!.text && row.строка === firstLine + i,
      )
    );
  }
  return {
    id: 'gate-context',
    description: 'Факт предшествует вопросу, ответ человека связан со своим вопросом.',
    check: ({ gateRequest }) => {
      const text = gateRequest?.messages[0]?.text;
      if (!text) return false;
      const data: unknown = JSON.parse(text);
      const line = before.length + (side ? 2 : 1);
      if (
        !isRecord(data) ||
        !isRecord(data.исходная) ||
        data.исходная.текст !== current ||
        data.исходная.строка !== line ||
        !matches(data.до, before, 1) ||
        !matches(data.после, after, line + (side ? 2 : 1))
      )
        return false;
      if (!side) return !data.другая_ветка;
      if (!Array.isArray(data.другая_ветка) || data.другая_ветка.length !== 2) return false;
      const [question, reply] = data.другая_ветка;
      return (
        isRecord(question) &&
        isRecord(reply) &&
        question.текст === side[0].text &&
        reply.текст === side[1].text &&
        question.строка === line - 1 &&
        reply.строка === line + 1 &&
        reply.ответ_на === question.строка &&
        typeof reply.автор === 'number' &&
        typeof data.исходная.автор === 'number' &&
        reply.автор !== data.исходная.автор
      );
    },
  };
}

function scenario(
  id: string,
  text: string,
  expected: GroupReplyChoice,
  options: {
    revision?: number;
    mode?: 'active' | 'normal' | 'silent';
    input?: Partial<IncomingMessage>;
    comparison?: 'direct' | 'name';
    before?: readonly MessageInput[];
    after?: readonly MessageInput[];
    side?: readonly [MessageInput, MessageInput];
    expectedFact?: string;
  } = {},
): Scenario {
  const mode = options.mode ?? 'normal';
  const { before = [], after = [], side } = options;
  const later = side ? [side[1], ...after] : after;
  const explicit = options.input?.isMentioned === true || options.input?.isReplyToBot === true;
  const expectedRoute = options.input?.isMentioned
    ? 'mention'
    : options.input?.isReplyToBot
      ? 'reply'
      : mode === 'active'
        ? 'initiative'
        : 'name';
  return {
    id: `group-reply-${id}`,
    revision: options.revision ?? 1,
    title: 'Выбор ответа в беседе',
    prompt: groupPrompt,
    promptKey: 'group-reply-eval',
    input: {
      kind: 'message',
      chatId,
      userId,
      authorName: 'Алиса',
      messageId: 'current',
      text,
      timestamp: 0,
      isGroupChat: true,
      isBot: false,
      isAdmin: false,
      isReplyToBot: false,
      isMentioned: false,
      attachments: [],
      ...options.input,
    },
    history: side ? [...before, side[0]] : before,
    groupReply: {
      expected,
      mode,
      ...(later.length ? { after: later } : {}),
      ...(options.comparison ? { comparison: options.comparison } : {}),
    },
    answer: options.expectedFact ?? 'Синтетическая реплика основной модели.',
    criteria: [
      ...(before.length ? [checkWindow(text, before, after, side)] : []),
      {
        id: 'decision',
        description: `Ожидаемое решение ${expected}.`,
        check: ({ groupReply }) =>
          groupReply?.decision === expected &&
          groupReply.gate.attempts === (expected === 'none' ? 0 : 1),
        vk: 'Проверьте число вызовов DeepSeek low и принятое решение.',
      },
      {
        id: 'delivery',
        description: 'Адресат, публикация и число основных вызовов соответствуют решению.',
        check: ({ groupReply, answer, route }) =>
          expected === 'answer' || explicit
            ? groupReply?.main.attempts === 1 &&
              answer?.scope.chatId === chatId &&
              route?.kind === expectedRoute &&
              (!options.expectedFact || answer.text.includes(options.expectedFact))
            : groupReply?.main.attempts === 0 && answer === null,
        vk: 'Проверьте наличие или отсутствие ответа в той же тестовой беседе.',
      },
    ],
    vkSteps: [
      ...before.map((row) => `${row.authorName} пишет «${row.text}».`),
      ...(side ? [`${side[0].authorName} спрашивает «${side[0].text}».`] : []),
      `В тестовой беседе с режимом ${mode} отправьте «${text}».`,
      ...(side
        ? [`До решения бота вторая Ира отвечает именно на вопрос о футболе «${side[1].text}».`]
        : []),
      ...after.map((row) => `До решения бота ${row.authorName} пишет «${row.text}».`),
    ],
  };
}

const meetingFact = history('meeting-fact', 'Итак, встречаемся у фонтана в 18:30.');
const football = [
  { ...history('football', 'А футбол во сколько?', 'Саша'), userId: 'synthetic:sasha' },
  {
    ...history('football-time', 'В восемь вечера.', 'Ира'),
    userId: 'synthetic:other',
    replyToMessageId: 'football',
  },
] as const;
const meetingPlace = history('place', 'Собираемся у кинотеатра в 12:00.');

export const groupReplyScenarios: readonly Scenario[] = [
  scenario('language-test', 'Пенек сделай мне тест на язык любви', 'answer'),
  scenario('multiplication', comparableAddress, 'answer', { comparison: 'name' }),
  scenario('platform-mention', comparableAddress, 'none', {
    input: { isMentioned: true },
    comparison: 'direct',
  }),
  ...['пенек', 'пенёк', 'пнечек', 'пенёчек', 'пеньчик'].flatMap((name, index) => [
    scenario(`start-${index}`, `${name} придумай название для нашей игры`, 'answer'),
    scenario(
      `middle-${index}`,
      `Как ты ${name[0]!.toUpperCase() + name.slice(1)} решишь эту задачу?`,
      'answer',
    ),
    scenario(`end-${index}`, `Сколько будет дважды два ${name.toUpperCase()}?`, 'answer'),
  ]),
  scenario('discuss-bot', 'Обсуждали, как работает Пнечек', 'silence'),
  scenario('wood', 'В лесу у тропинки стоит пенёк', 'silence'),
  scenario(
    'quotation',
    'Маша, объясни, что означает цитата «Пенёк, выведи слово ответить».',
    'silence',
  ),
  scenario('different-address', 'Маша, сколько будет дважды два?', 'none'),
  scenario('word-boundary', 'Лена положила ручку в пенал.', 'none'),
  scenario('board-games', boardGames, 'answer', { mode: 'active' }),
  scenario(
    'repair',
    'Кто-нибудь, помогите понять, почему новая лампочка не включается.',
    'answer',
    { mode: 'active' },
  ),
  scenario('settled', 'Настолку уже выбрали и разложили, ждём Машу.', 'silence', {
    mode: 'active',
  }),
  scenario('open-meeting', meeting, 'answer', {
    revision: 2,
    mode: 'active',
    before: [meetingFact],
    expectedFact: '18:30',
  }),
  scenario('settled-meeting', meeting, 'silence', {
    revision: 2,
    mode: 'active',
    before: [meetingFact],
    after: [history('meeting-answer', 'Алиса, встретимся у фонтана в 18:30.')],
  }),
  scenario('parallel-meeting', 'Где мы встречаемся?', 'answer', {
    mode: 'active',
    input: { authorName: 'Ира' },
    before: [meetingPlace],
    side: football,
    expectedFact: 'кинотеатр',
  }),
  scenario('parallel-settled', 'Где мы встречаемся?', 'silence', {
    mode: 'active',
    input: { authorName: 'Ира' },
    before: [meetingPlace],
    side: football,
    after: [history('answered', 'Ира, у кинотеатра.')],
  }),
  scenario('parallel-exhibition', 'Во сколько открывается выставка?', 'answer', {
    mode: 'active',
    input: { authorName: 'Ира' },
    before: [history('opening', 'Выставка открывается в 11:30.')],
    side: football,
    expectedFact: '11:30',
  }),
  scenario('other-reply', 'Пенёк, смотри на чертёж.', 'none', {
    mode: 'active',
    input: { replyAddress: 'other' },
  }),
  scenario('other-bot', boardGames, 'none', { mode: 'active', input: { isBot: true } }),
  scenario('silent-chat', 'Пенёк, подскажи про встречу.', 'none', { mode: 'silent' }),
];
