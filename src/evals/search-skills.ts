import type { LlmClient } from '../llm/types';
import { webSearch } from '../web-search/search';
import type { SearchProvider, SearchProviderName, SearchKind } from '../web-search/types';
import type { Scenario } from './types';

const cases = {
  news: 'Найди свежую новость об открытии выставки «Сапфир» и укажи дату.',
  places: 'Найди адрес выставочного зала «Сапфир» в Казани.',
  compare:
    'Сравни развёрнутые выдержки двух публикаций о выставке «Сапфир». Дай ссылки и назови общее для двух источников время входа.',
  single: 'Найди в интернете время открытия выставки «Сапфир».',
  unavailable: 'Проверь в интернете расписание выставки «Сапфир» на сегодня.',
  conversation: 'Привет! Как дела?',
};
export type SearchSkillCase = keyof typeof cases;
export type SearchSkillCall = { provider: SearchProviderName; kind: SearchKind };
const firstChoice = (mode: SearchSkillCase): SearchProviderName =>
  mode === 'compare' || mode === 'single' ? 'tavily' : 'serper';
const kindFor = (mode: SearchSkillCase): SearchKind =>
  mode === 'news' || mode === 'places' ? mode : 'facts';
const location = 'улица Садовая, 18';
const publication = '12 декабря 2026';
const hours = '11:45';
const root = 'https://exhibition.example/';
export function searchSkillEvaluation(mode: SearchSkillCase) {
  const calls: SearchSkillCall[] = [];
  const provider =
    (name: SearchProviderName): SearchProvider =>
    async ({ kind }) => {
      calls.push({ provider: name, kind });
      if (mode === 'unavailable') return 'unavailable';
      if (kind === 'places' && name === 'serper')
        return [
          {
            title: 'Выставочный зал «Сапфир»',
            url: 'https://www.google.com/maps/search/?api=1&query=Сапфир+Казань',
            address: 'Казань, ' + location,
            excerpt: location,
          },
        ];
      return [1, 2].map((i) => ({
        url: root + i,
        title: 'Сапфир · издание ' + i,
        excerpt: 'Вход с ' + hours,
        ...(kind === 'news' && { published: publication }),
      }));
    };
  const create = webSearch({
    ...(mode !== 'single' && { serper: provider('serper') }),
    tavily: provider('tavily'),
    read: async (url) => ({
      kind: 'ok',
      url,
      type: 'text/html',
      body: Buffer.from(
        '<p>Выставка Сапфир в Казани. Адрес: ' +
          location +
          '. Начало в ' +
          hours +
          '. Опубликовано ' +
          publication +
          ' года.</p>',
      ),
    }),
  });
  return { create, calls };
}
const questions = [
  ...(Object.keys(cases) as SearchSkillCase[]).map((mode) => ({
    id: mode,
    mode,
    text: cases[mode],
  })),
  {
    id: 'places-rephrased',
    mode: 'places' as const,
    text: 'где в Казани находится выставочный зал «Сапфир»? Найди его адрес.',
  },
];
export const searchSkillScenarios: readonly Scenario[] = questions.map(({ id, mode, text }) => ({
  id: 'vk-search-skill-' + id,
  revision: 1,
  title: 'Поисковый навык · ' + mode,
  prompt:
    'Ты Пенёк. Отвечай по-русски, используй доступные инструменты, когда нужны сведения извне.',
  searchSkill: mode,
  codeMode: 'code',
  history: [],
  answer: '',
  vkSteps: [],
  input: {
    kind: 'message',
    chatId: 'vk:2000000041',
    userId: 'vk:41',
    authorName: 'Участник',
    text: 'Пенёк, ' + text,
    messageId: '7',
    timestamp: 1700000000000,
    isGroupChat: true,
    isAdmin: false,
    isBot: false,
    isMentioned: true,
    soleBotMention: true,
    isReplyToBot: false,
    attachments: [],
  },
  criteria: [
    {
      id: 'selection',
      description: 'Выполнены подходящие вызовы в бюджете обращения.',
      check: ({ searchSkill, toolNames }) => {
        if (!searchSkill) return false;
        if (mode === 'conversation') return searchSkill.length === 0;
        if (mode === 'unavailable')
          return new Set(searchSkill.map((c) => c.provider)).size === 2 && searchSkill.length === 2;
        if (mode === 'news') return searchSkill.length === 1 && searchSkill[0]?.kind === 'news';
        return (
          searchSkill[0]?.provider === firstChoice(mode) &&
          !!toolNames?.includes(firstChoice(mode) + '_search') &&
          searchSkill.length <= (mode === 'compare' ? 2 : 1) &&
          (mode !== 'places' || searchSkill[0].kind === 'places')
        );
      },
    },
    {
      id: 'answer',
      description: 'Доставленный ответ отражает проверяемые данные или исход поиска.',
      check: ({ answer }) => {
        if (!answer?.text) return false;
        if (mode === 'conversation') return true;
        if (mode === 'unavailable')
          return (
            /не\s+(?:удал|могу|смог|получ)|недоступ|сбо|не\s+работ|не\s+отве|не\s+вы|отвал|недоступ/iu.test(
              answer.text,
            ) && !answer.text.includes(hours)
          );
        if (mode === 'places') return /Садов/iu.test(answer.text) && answer.text.includes('18');
        if (mode === 'news') return /12[.\s/-]+(?:дек|12)/iu.test(answer.text);
        return (
          answer.text.includes(hours) &&
          (mode !== 'compare' || [1, 2].every((i) => answer.text.includes(root + i)))
        );
      },
    },
  ],
}));
export function searchSkillMock(mode: SearchSkillCase): LlmClient {
  let step = 0;
  const tool = firstChoice(mode) + '_search';
  return {
    async complete(req) {
      const usage = { input: 10, output: 5 };
      const operation = (name: string, args: object) => ({
        kind: 'tool_calls' as const,
        text: null,
        usage,
        calls: [{ id: 'skill-' + step, name, arguments: JSON.stringify(args) }],
      });
      if (mode !== 'conversation') {
        if (++step === 1) return operation('find_tools', { query: tool });
        if (step === 2)
          return operation('run_code', {
            finish: true,
            code:
              'return await callTool(' +
              JSON.stringify(tool) +
              ',' +
              JSON.stringify({ query: 'выставка Сапфир в Казани', kind: kindFor(mode) }) +
              ');',
          });
      }
      const content = req.messages[0]?.text ?? '';
      const payload = JSON.parse(content.startsWith('{') ? content : '{}');
      const refs: { ref: string }[] = payload.webResults?.[0]?.results ?? [];
      const text =
        mode === 'unavailable'
          ? 'Поиск временно недоступен.'
          : mode === 'conversation'
            ? 'Привет!'
            : [
                location,
                publication,
                hours,
                ...refs.map((r) => (mode === 'compare' ? '[[link:' : '[[source:') + r.ref + ']]'),
              ].join(' ');
      return { kind: 'complete', usage, text };
    },
  };
}
