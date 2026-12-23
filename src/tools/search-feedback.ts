import type { SearchDenial } from '../contracts/reply-diagnostics';
import type { ToolReply } from './registry';

const productReads = new Set([
  'product_search',
  'product_compare',
  'product_details',
  'product_reviews',
]);
const searches = new Set([
  'web_search',
  'search_facts',
  'serper_search',
  'tavily_search',
  ...productReads,
]);

const hints = {
  schema: 'Сверь поля и допустимые значения с выданной схемой.',
  product: 'Сверь параметры товара с выданной схемой. Не меняй условия автора.',
  query: 'Для нового поиска нужны непустой query до 260 символов и kind из схемы.',
  marketplace:
    'marketplace допустим только с kind=product и query, если такой вид есть в схеме. Сохрани площадку автора.',
  period: 'period допустим только при kind=news. Для других видов убери period.',
  reserve: 'Используй только reserve с выданным round либо отдельный новый запрос без reserve.',
  private_data: 'Сработала защита данных. Не передавай их другим способом.',
  restricted_choice:
    'Параметры противоречат условиям выбора. Не расширяй условия и не меняй площадку. При необходимости уточни выбор.',
  access_denied: 'Нет разрешения на этот вызов. Не обходи запрет.',
} as const;
export type SearchIssue = keyof typeof hints;

function category(issue: SearchIssue): SearchDenial {
  switch (issue) {
    case 'private_data':
    case 'restricted_choice':
    case 'access_denied':
      return issue;
    default:
      return 'invalid_arguments';
  }
}

export function denySearch(issue: SearchIssue): ToolReply {
  const reason = category(issue);
  return {
    text: JSON.stringify({ status: 'denied', reason, hint: hints[issue] }),
    outcome: 'denied',
    searchIssue: issue,
    ...(reason === 'invalid_arguments' && { rejection: 'invalid_arguments' as const }),
  };
}

// Состояние одного обращения. Текст и возвращённый скриптом JSON здесь не читаются.
export function searchFeedback() {
  let pending: SearchIssue | undefined;
  let firstStep: number | undefined;
  let repeated = false;
  let issued: string | undefined;
  return {
    issuedRead(name: string) {
      issued = productReads.has(name) ? name : undefined;
    },
    catalogRetry(call: { name: string; arguments: string }) {
      if (pending || !issued || call.name !== 'find_tools') return;
      try {
        const query: unknown = JSON.parse(call.arguments)?.query;
        if (typeof query !== 'string' || query.trim().toLowerCase() !== issued) return;
      } catch {
        return;
      }
      return (
        '\nСхема уже получена. Для текущей просьбы используй run_code с return await callTool("' +
        issued +
        '", args) по выданной схеме. Сохрани условия автора. Если данных не хватает, уточни их.'
      );
    },
    // У чтений помощника нет номера хода основной модели. Они попадают только в трассу.
    observe(name: string, result: ToolReply, step: number | undefined) {
      if (!searches.has(name)) return {};
      if (step !== undefined) issued = undefined;
      if (result.outcome !== 'denied') {
        if (step === undefined) return {};
        pending = undefined;
        firstStep = undefined;
        repeated = false;
        return {};
      }
      const issue =
        result.searchIssue ??
        (result.rejection === 'invalid_arguments' ? 'schema' : 'access_denied');
      const searchDenial = category(issue);
      if (step === undefined) return { searchDenial };
      pending = issue;
      if (searchDenial === 'invalid_arguments') {
        firstStep ??= step;
        repeated = step > firstStep;
      }
      return { searchDenial };
    },
    repeated: () => repeated,
    instruction() {
      if (!pending) return '';
      const repair = category(pending) === 'invalid_arguments' && !repeated;
      return (
        '\nЗапрос не отправлен. Это местный отказ. Отвечай на текущую просьбу из current.text. Не подменяй её предыдущим вопросом. Не сообщай о сбое поисковика или пустой выдаче. ' +
        hints[pending] +
        (repair
          ? ' Исправь параметры один раз, сохраняя ограничения автора. Уже выполненные действия не повторяй.'
          : ' Не повторяй этот поиск. Ответь по имеющимся данным или уточни просьбу.')
      );
    },
  };
}
