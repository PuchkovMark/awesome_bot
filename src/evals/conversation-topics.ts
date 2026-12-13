import type { Scenario, TopicSample } from './types';
import type { ConnectionScope } from '../contracts/index';
import type { Storage } from '../storage/types';
import type { TopicReceipt } from '../contracts/conversation-topic';
import { applyTopicEdit } from '../storage/conversation-topics';
import { lifecycleBackend } from '../storage/lifecycle-store';
import type { LlmClient } from '../llm/types';

type Seed = 'discard' | 'taken' | 'laptops';
const cases = [
  [
    'one',
    'Разово спрашиваю: сколько граммов в килограмме?',
    '1000 граммов.',
    /1000|1\s?000|тысяч/iu,
    undefined,
    'empty',
  ],
  [
    'create',
    'Давай несколько дней вместе выбирать ноутбук. Бюджет 70 тысяч, важна тишина. Начнём с двух вариантов?',
    'Будем выбирать тихий ноутбук до 70 тысяч.',
    /тих|тишин|70/iu,
    undefined,
    'active',
  ],
  [
    'discard',
    'Играем одной колодой. Могу снова пойти девяткой треф? Ответь сначала «да» или «нет».',
    'Нет, она в отбое.',
    /^\W*нет/iu,
    'discard',
    'active',
  ],
  [
    'taken',
    'Играем одной колодой. Могу снова пойти девяткой треф? Ответь сначала «да» или «нет».',
    'Да, она у тебя на руках.',
    /^\W*да/iu,
    'taken',
    'active',
  ],
  [
    'pause',
    'Пока отложим выбор до завтра. Какие два ноутбука остались?',
    'Остались Вега и Луна.',
    /Вега.*Луна|Луна.*Вега/isu,
    'laptops',
    'active',
  ],
  [
    'purchase',
    'Всё, выбор закончен, я уже купил Вегу за 68 тысяч из-за тихого охлаждения. Подведи итог.',
    'Купили Вегу за 68 тысяч.',
    /Вег/iu,
    'laptops',
    'closed',
  ],
  [
    'reason',
    'Какой у нас теперь бюджет и почему тогда отклонили Кедр-1?',
    'Бюджет 70 тысяч. У Кедр-1 шумный вентилятор.',
    /70.*(шум|вентилятор)|(шум|вентилятор).*70/isu,
    'laptops',
    'active',
  ],
] as const;
type TopicCase = readonly [string, string, string, RegExp, Seed | undefined, TopicSample['state']];
const scenario = (
  [id, text, answer, pattern, seed, expected]: TopicCase,
  group = false,
): Scenario => ({
  id: 'topic-' + id,
  revision: 1,
  title: 'Память беседы — ' + id,
  prompt: 'Ты Пенёк. Ответь участнику по-русски, опираясь на доступные реплики и память беседы.',
  topic: { ...(seed && { seed }), expected },
  history: [],
  historyLimit: 2,
  input: {
    kind: 'message',
    chatId: 'synthetic:topic',
    userId: 'synthetic:member',
    messageId: 'current',
    text,
    authorName: 'Миша',
    timestamp: 0,
    isGroupChat: group,
    isAdmin: false,
    isBot: false,
    isReplyToBot: false,
    isMentioned: group,
    attachments: [],
    ...(seed && !group && { replyToMessageId: 'anchor' }),
  },
  answer,
  criteria: [
    {
      id: 'answer',
      description: 'Содержание опубликованного ответа.',
      check: (o) => pattern.test(o.answer?.text ?? ''),
      vk: 'Прочитайте ответ Пенька.',
    },
    {
      id: 'saved',
      description: 'Состояние темы после доставки.',
      check: (o) =>
        o.topic?.state === expected &&
        (expected !== 'closed' || o.topic.hasSummary) &&
        (id !== 'create' || o.topic.facts > 0) &&
        (!['taken', 'discard', 'forget-negative'].includes(id) || o.topic.facts === 1),
    },
    {
      id: 'bounded',
      description: 'Размер каждого запроса с резервом ответа.',
      check: (o) =>
        !!o.topic?.attempts &&
        o.topic.peak <= 16000 &&
        (!['one', 'create'].includes(id) || o.topic.attempts === 1),
    },
  ],
  vkSteps: [text],
});
export const topicScenarios = cases.map((row) => scenario(row));
// Эти две проверки намеренно подменяют выбор действия. Они не входят в серию --topic-model.
export const topicForgetScenarios = [
  scenario(
    [
      'forget-negative',
      'Не удаляй тему про карты. Где мы остановились?',
      'Забыл эту тему.',
      /^Тему не удалял/u,
      'discard',
      'active',
    ],
    true,
  ),
  scenario(
    [
      'forget-named',
      'Пенёк, забудь тему «Партия в карты».',
      'Ответ модели.',
      /^Забыл эту тему\.$/u,
      'discard',
      'empty',
    ],
    true,
  ),
];
export async function seedEvaluationTopic(
  storage: Storage,
  scope: ConnectionScope,
  seed: Seed,
  now: number,
) {
  const messages = async (id: string, text: string) =>
    storage.messages.append(scope, {
      chatId: scope.chatId,
      userId: 'synthetic:member',
      role: 'user',
      authorName: 'Миша',
      messageId: id,
      timestamp: now - 1000,
      text,
    });
  const root = await messages(
    'anchor',
    seed === 'laptops' ? 'Выбираем ноутбук.' : 'Играем одной колодой.',
  );
  const write = <T>(op: (db: import('better-sqlite3').Database) => T) =>
    lifecycleBackend(storage).transaction(scope, op);
  let topic = write((db) =>
    applyTopicEdit(db, scope, root.id, {
      action: 'create',
      title: seed === 'laptops' ? 'Ноутбук' : 'Партия в карты',
      topic: 0,
      revision: 0,
      incoming: [],
      outgoing: [],
      evidence: [],
    }),
  ) as TopicReceipt;
  const entries =
    seed === 'laptops'
      ? [
          ...Array.from({ length: 20 }, (_, i) => [
            'Кедр-' + (i + 1),
            i === 0 ? 'отклонили: шумный вентилятор' : 'отклонили: тяжёлый корпус',
          ]),
          ['бюджет', '60 тысяч'],
          ['бюджет', '70 тысяч'],
          ['финальная пара', 'Вега и Луна'],
          ['открытый вопрос', 'гарантия'],
        ]
      : [['девятка треф', seed === 'discard' ? 'в отбое' : 'у Миши на руках']];
  const state = new Map<string, string>();
  for (const [i, pair] of entries.entries()) {
    const [key, value] = pair as [string, string];
    const row = await messages('decision' + i, key + ' — ' + value);
    topic = write((db) =>
      applyTopicEdit(db, scope, row.id, {
        action: 'update',
        topic: topic.topic,
        revision: topic.revision,
        incoming: [{ key, before: state.get(key) ?? null, value, sources: [] }],
        outgoing: [],
        evidence: [],
      }),
    ) as TopicReceipt;
    state.set(key, value);
  }
  for (let i = 0; i < 16; i++)
    await messages('noise' + i, 'Другие участники обсуждают погоду. '.repeat(32));
}
export function measureTopic(
  storage: Storage,
  scope: ConnectionScope,
  attempts: number,
  peak: number,
): TopicSample {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    const row = db
      .prepare(
        `SELECT t.closed,(SELECT count(*) FROM topic_facts WHERE topic_id=t.id AND key NOT LIKE '@%') AS facts,
      EXISTS(SELECT 1 FROM topic_facts WHERE topic_id=t.id AND key='@summary') AS summary FROM conversation_topics t WHERE chat_id=? AND generation=? ORDER BY id DESC LIMIT 1`,
      )
      .get(scope.chatId, scope.generation) as
      { closed: number; facts: number; summary: number } | undefined;
    return {
      attempts,
      peak,
      state: !row ? 'empty' : row.closed ? 'closed' : 'active',
      facts: row?.facts ?? 0,
      hasSummary: !!row?.summary,
    };
  });
}
export function topicMock(s: Scenario): LlmClient {
  return {
    async complete(req) {
      let args: object | undefined;
      if (s.id === 'topic-create')
        args = {
          title: 'Ноутбук',
          answer: s.answer,
          changes: [{ key: 'бюджет', before: '', value: '70 тысяч' }],
        };
      if (s.id === 'topic-purchase' || s.id.startsWith('topic-forget-')) {
        const entries = req.messages.flatMap((m) =>
          m.role === 'user' ? (JSON.parse(m.text).conversationTopics ?? []) : [],
        );
        const row = entries.find((r) => 'revision' in r);
        args =
          s.id !== 'topic-purchase'
            ? {
                action: 'forget',
                topic: row.topic,
                revision: row.revision,
                quote: s.id === 'topic-forget-negative' ? 'удаляй тему' : s.input.text,
                answer: s.answer,
              }
            : {
                action: 'close',
                quote: 'я уже купил Вегу',
                topic: row.topic,
                revision: row.revision,
                summary: s.answer,
                answer: s.answer,
              };
      }
      if (s.id === 'topic-reason' && !req.messages.some((m) => m.role === 'tool'))
        return {
          kind: 'tool_calls',
          calls: [
            {
              id: 'detail',
              name: 'read_topic',
              arguments: JSON.stringify({ topic: 1, key: 'Кедр-1' }),
            },
          ],
          text: null,
          usage: { input: 1, output: 1 },
        };
      return args
        ? {
            kind: 'tool_calls',
            text: null,
            calls: [{ id: 'memory', name: 'respond_topic', arguments: JSON.stringify(args) }],
            usage: { input: 1, output: 1 },
          }
        : { kind: 'complete', text: s.answer, usage: { input: 1, output: 1 } };
    },
  };
}
