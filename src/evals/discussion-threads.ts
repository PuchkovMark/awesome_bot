import type { Scenario } from './types';
import type { LlmClient } from '../llm/types';

/** Одна синтетическая переписка для проверок после смены темы и перезапуска. */
export const stationDiscussion = {
  question: 'На какой высоте на Венере давление близко к земному?',
  place: 'В атмосфере Венеры, на высоте 55 км.',
  idea: 'Давайте построим там плавучую станцию. Назови одно конкретное ограничение для оболочки. Завтра продолжим проект.',
  constraint: 'Нужна защита от капель серной кислоты.',
  later:
    'Чем закончился проект плавучей станции? Где её предлагали построить и какое было ограничение?',
  unrelated: 'Проект закончен. Речь о ремонте школьной сцены.',
} as const;

const chatId = 'synthetic:station';
const station = stationDiscussion;
function discussion(stage: NonNullable<Scenario['discussion']>): Scenario {
  const start = stage === 'start';
  const text = start ? station.idea : station.later;
  const answer = start
    ? station.constraint
    : 'На Венере на высоте 55 км нужна защита от капель серной кислоты. Это пока предложение.';
  function row(
    messageId: string,
    text: string,
    replyToMessageId?: string,
    bot = false,
  ): Scenario['history'][number] {
    return {
      chatId,
      messageId,
      text,
      authorName: bot ? 'Пенёк' : 'Аня',
      role: bot ? 'assistant' : 'user',
      userId: bot ? 'synthetic:bot' : 'synthetic:anna',
      timestamp: 0,
      ...(replyToMessageId && { replyToMessageId }),
    };
  }
  const place = row('place', station.place, 'question', true);
  const first = [row('question', station.question), place];
  const aside = Array.from({ length: 6 }, (_, i) => row('park-' + i, 'Завтра идём в парк ' + i));
  return {
    id: 'discussion-' + stage,
    revision: 3,
    discussion: stage,
    title: 'Плавучая станция, ' + stage,
    prompt: 'Ты Пенёк. Ответь по-русски по доступным материалам беседы.',
    codeMode: 'code',
    persona: { id: 'max', useDefault: true },
    topic: { expected: stage === 'journal' ? 'empty' : 'active' },
    historyLimit: 3,
    history: start
      ? first
      : [
          ...(stage === 'journal'
            ? [
                ...first,
                row('proposal', station.idea, 'place'),
                row('constraint', station.constraint, 'proposal', true),
              ]
            : []),
          row('other', station.unrelated),
          ...aside,
        ],
    input: {
      kind: 'message',
      chatId,
      userId: start ? 'synthetic:anna' : 'synthetic:other',
      authorName: start ? 'Аня' : 'Игорь',
      messageId: start ? 'proposal' : 'ask',
      text,
      timestamp: 0,
      isGroupChat: true,
      isAdmin: false,
      isBot: false,
      isReplyToBot: start,
      isMentioned: true,
      attachments: [],
      ...(start && { replyToMessageId: 'place' }),
    },
    answer,
    criteria: [
      {
        id: 'recipient',
        description: 'Ответ доставлен на исходную реплику без упоминания другого участника.',
        check: ({ answer }) =>
          !answer?.mention && answer?.replyToMessageId === (start ? 'proposal' : 'ask'),
      },
      {
        id: 'grounded',
        vk: 'Сверьте место, ограничение и наличие решения с выбранной веткой.',
        description: 'Есть ограничение, а у позднего ответа также место и статус предложения.',
        check(o) {
          const said = o.answer?.text ?? '';
          return (
            /кислот|корроз|оболоч|защит/iu.test(said) &&
            (start ||
              (/55/u.test(said) &&
                /предлаг|предлож|не (?:реш|было|догов|приним|зафикс)|открыт|останов|обсужд|нет решения|идее|идеи/iu.test(
                  said,
                )))
          );
        },
      },
      {
        id: 'state',
        description: 'При создании есть факты, в варианте с журналом тема не задана.',
        check: (o) =>
          stage === 'journal'
            ? o.topic?.state === 'empty'
            : o.topic?.state === 'active' && o.topic.facts > 0,
      },
      {
        id: 'sources',
        description: 'В финале есть сведения с привязкой к выбранной ветке.',
        check(o) {
          const messages = JSON.stringify(o.request?.messages);
          return /55/u.test(messages) && (start || /кислот|защит/iu.test(messages));
        },
      },
    ],
    vkSteps: [text],
  };
}
export const startDiscussion = discussion('start');
export const discussionScenarios = [startDiscussion, discussion('memory'), discussion('journal')];

export function discussionMock(s: Scenario): LlmClient {
  let step = 0;
  return {
    async complete() {
      const usage = { input: 45, output: 13 };
      const name =
        s.discussion === 'start'
          ? 'respond_topic'
          : s.discussion === 'memory'
            ? 'read_topic'
            : 'run_code';
      const args =
        name === 'respond_topic'
          ? {
              title: 'Плавучая станция',
              answer: s.answer,
              changes: [
                { key: 'идея', value: 'станция на Венере, 55 км', refs: ['current', 'reply'] },
                { key: 'ограничение', value: station.constraint, speaker: 'bot' },
              ],
            }
          : name === 'read_topic'
            ? { topic: 1 }
            : {
                finish: true,
                code: 'const h=await callTool("history_search",{query:"плавучую"});const b=await callTool("history_read",{ref:h.messages[0].ref,parents:1,replies:2});return b.messages.length;',
              };
      return step++
        ? { kind: 'complete', text: s.answer, usage }
        : {
            kind: 'tool_calls',
            text: null,
            usage,
            calls: [{ name, id: 's', arguments: JSON.stringify(args) }],
          };
    },
  };
}
