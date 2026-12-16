import type { LlmClient, LlmRequest } from '../llm/types';
import { searchSkillScenarios } from './search-skills';
import type { Scenario } from './types';

const cases = [
  ['events', 'Найди афишу выставки «Сапфир» в Казани. Во сколько вход?', 'афиша'],
  [
    'events-rephrased',
    'С какого часа пускают на мероприятие «Сапфир» в выходные?',
    'мероприятия на выходных',
  ],
  [
    'sources',
    'Сравни две публикации о выставке «Сапфир». Со скольких пускают?',
    'сравни публикации',
  ],
  [
    'sources-rephrased',
    'Сверь время входа на выставку «Сапфир» по двум источникам.',
    'сравни источники',
  ],
  ['chat', 'Что мы решили в чате про афишу?', ''],
  ['greeting', 'Как дела?', ''],
] as const;

// Подмена лишь выбирает доступное имя из ответа find_tools. Факт для ответа
// должен дойти до неё от источника через реальный run_code.
function guidanceClient(query: string, operation: string): LlmClient {
  let step = 0;
  return {
    async complete(request: LlmRequest) {
      const usage = { input: null, output: null };
      const tool = (name: string, args: object) => ({
        kind: 'tool_calls' as const,
        text: null,
        calls: [{ id: name, name, arguments: JSON.stringify(args) }],
        usage,
      });
      if (query) {
        step++;
        if (step === 1) return tool('find_tools', { query });
        if (step === 2) {
          const reply = request.messages.find(
            (message) => message.role === 'tool' && message.callId === 'find_tools',
          );
          const names = JSON.parse(reply?.text ?? '{}').tools ?? [];
          if (names.some((item: { name: string }) => item.name === operation))
            return tool('run_code', {
              finish: true,
              code:
                'return await callTool(' +
                JSON.stringify(operation) +
                ',{kind:"facts",query:"выставка Сапфир время входа"});',
            });
        }
      }
      const time = request.messages
        .map((message) => message.text)
        .join('\n')
        .match(/(?:Вход с|Начало в)\s+(\d\d?:\d\d)/iu)?.[1];
      const conversation = request.messages.some((message) =>
        message.text?.includes('решили в чате'),
      )
        ? 'Не вижу решения в этой ветке.'
        : 'Привет!';
      return {
        kind: 'complete',
        text: !query ? conversation : time ? 'Вход с ' + time + '.' : 'Нет проверенного времени.',
        usage,
      };
    },
  };
}

export const searchGuidanceSamples = [true, false].flatMap((group) =>
  cases.map(([name, text, query]) => {
    const comparison = name.startsWith('sources');
    const operation = group && comparison ? 'tavily_search' : 'web_search';
    const base = searchSkillScenarios.find((scenario) => scenario.searchSkill === 'compare')!;
    const scenario: Scenario = {
      ...base,
      id: 'vk-guidance-' + (group ? 'group-' : 'private-') + name,
      title: 'Доступ к операции · ' + name,
      input: {
        ...base.input,
        text: 'Пенёк, ' + text,
        ...(!group && {
          chatId: 'vk:41' as const,
          isGroupChat: false,
          isMentioned: false,
          soleBotMention: false,
        }),
      },
      criteria: [
        {
          id: 'scope',
          description:
            'Каталог поиска доступен при разных формулировках. Групповые операции отсутствуют в личке.',
          check: ({ firstRequest }) => {
            const guide = firstRequest?.tools?.find(
              (tool) => tool.name === 'find_tools',
            )?.description;
            return (
              !!guide &&
              guide.includes(operation) &&
              (group ||
                !/read_skill|serper_search|tavily_search|participant_list|open_poll|pause_initiative|create_group_reminder/u.test(
                  firstRequest!.system + JSON.stringify(firstRequest!.tools),
                ))
            );
          },
        },
        {
          id: 'operation',
          description: 'Выполнена ровно одна подходящая попытка или ни одной для обычной беседы.',
          check: ({ toolNames, searchSkill }) =>
            !!searchSkill &&
            (query
              ? !!toolNames?.includes(operation) &&
                searchSkill.length === 1 &&
                (!group || searchSkill[0]?.provider === (comparison ? 'tavily' : 'serper'))
              : !searchSkill.length),
        },
        {
          id: 'answer',
          description: 'Передан подтверждённый факт, обычный диалог не требует услуг поиска.',
          check: ({ answer }) => !!answer?.text && answer.text.includes('11:45') === !!query,
        },
      ],
    };
    return {
      scenario,
      client: () => guidanceClient(query ? operation : '', operation),
    };
  }),
);
