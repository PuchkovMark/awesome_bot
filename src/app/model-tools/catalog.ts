import { compactReadingHelp, operationGuide } from '../../tools/code-mode';
import { estimateRequestInput } from '../../core/context/budget';
import {
  actionReceiptReserve,
  catalogHistory,
  catalogReserve,
  fitPrivateHistory,
} from '../../core/context/history-window';
import type { LlmRequest, LlmToolDescription } from '../../llm/types';
import type { JsonObject, JsonValue } from '../../contracts/json';
type Schemas = readonly LlmToolDescription[];
type Names = readonly { readonly name: string }[];

// Пересказ возвращает ответ отдельно. С этим же запасом подбираем историю.
export const recapReserve = 600;
interface CodeSelection {
  initial: Schemas;
  available: Schemas;
  native: Schemas;
  request: LlmRequest;
  limit: number;
  groupCatalog: boolean;
  reserve: number;
  webReserve?: number;
  discoveredWrites: ReadonlySet<string>;
  offerSkill: boolean;
  replyToMeme?: boolean;
  privateMeme?: boolean;
  initiativeMemeHint?: string;
  creationSchema: LlmToolDescription | undefined;
  topicReading: boolean;
}

/** Схемы уже проверены реестром. Известное имя не добавляет отсутствующую операцию. */
export function codeSchemas(input: CodeSelection) {
  const {
    initial,
    available,
    native,
    request,
    limit,
    groupCatalog,
    reserve,
    discoveredWrites,
    offerSkill,
    creationSchema,
    topicReading,
  } = input;
  let offered = initial;
  const noRoom: string[] = [];
  if (groupCatalog)
    offered = offered.map((tool) =>
      tool.name === 'find_tools'
        ? {
            ...tool,
            description: tool.description + ' ' + operationGuide(available),
          }
        : tool,
    );
  let basis = request;
  const fits = (tools: Schemas, room = reserve) =>
    estimateRequestInput({ ...basis, tools }) + room <= limit;
  // При нехватке места полные параметры доступны через find_tools.
  if (groupCatalog && !fits([...offered, ...native])) offered = offered.map(compactReadingHelp);
  if (
    groupCatalog &&
    !fits([...offered, ...native, ...(creationSchema ? [creationSchema] : [])], reserve)
  ) {
    offered = offered.map((t) =>
      t.name === 'run_code'
        ? {
            ...t,
            description:
              'return await callTool(name,args). finish=true. ' +
              (available.some((item) => item.name === 'participant_changes')
                ? 'Состав: participant_changes. '
                : '') +
              'Схемы: find_tools.',
          }
        : t.name === 'find_tools'
          ? {
              ...t,
              description:
                'Схемы по точному имени. ' + available.map((item) => item.name).join(', '),
            }
          : t,
    );
  }
  // Если даже сокращённые схемы вытеснены историей, проверь их вместе
  // с вопросом, веткой ответа и уже полученными результатами.
  if (groupCatalog && !fits(offered, catalogReserve)) basis = catalogHistory(request);
  if (!fits(offered, catalogReserve)) {
    noRoom.push(...offered.map((t) => t.name));
    offered = [];
  }
  const offer = (tool: LlmToolDescription, room = reserve) => {
    if (offered.some((t) => t.name === tool.name)) return;
    const candidate = [...offered, tool];
    // Даже короткая дополнительная схема не должна вытеснять выдачу поиска.
    if (fits(candidate, Math.max(room, input.webReserve ?? 0))) offered = candidate;
    else noRoom.push(tool.name);
  };
  // Повторная проверка по актуальному реестру. Справка и запуск кода уступают
  // место выбранному действию вместе с квитанцией. Приоритет у последнего выбора.
  const selected = [...discoveredWrites].reverse().flatMap((name) => {
    const tool = available.find((t) => t.name === name);
    return tool ? [tool] : [];
  });
  const receipt = actionReceiptReserve;
  if (selected.length && !fits(selected, receipt)) basis = fitPrivateHistory(basis, 0);
  // У справки и поиска остаётся резерв под результат. Если он вытеснит
  // уже выбранную операцию, сначала выдаём её с местом под квитанцию.
  if (
    selected.length &&
    !fits([...offered, ...selected], Math.max(receipt, input.webReserve ?? 0))
  ) {
    const priority: LlmToolDescription[] = [];
    for (const tool of selected) if (fits([...priority, tool], receipt)) priority.push(tool);
    if (priority.length) {
      const optional = offered;
      offered = priority;
      for (const tool of optional) offer(tool, receipt);
    }
  }
  for (const tool of selected) offer(tool, receipt);
  // В узком окне серия может вытеснить проверку запроса на правку.
  // Здесь нужна короткая квитанция с просьбой выбрать один снимок.
  if (request.messages.some((message) => message.role === 'user' && message.images)) {
    const image = available.find((tool) => tool.name === 'generate_image');
    if (image) offer(image, 640);
  }
  for (const tool of available)
    if (
      (offerSkill && tool.name === 'read_skill') ||
      tool.name === 'generate_image' ||
      tool.name === 'get_weather' ||
      tool.name === 'search_facts' ||
      tool.name === 'select_web_evidence'
    )
      offer(tool);
  if (!groupCatalog || input.replyToMeme || input.privateMeme) {
    const joke = available.find((tool) => tool.name === 'make_meme');
    if (joke) {
      // При инициативе пояснения к рисункам могут не поместиться. Сам список
      // разрешённых сцен остаётся в схеме, которую проверяет реестр.
      const brief = input.initiativeMemeHint;
      offer(brief && !fits([...offered, joke], 0) ? { ...joke, description: brief } : joke, 0);
    }
  }
  if (groupCatalog && creationSchema) offer(creationSchema, 1024);
  const read = topicReading && available.find((t) => t.name === 'read_topic');
  if (read) offer(read);
  for (const tool of native) {
    // В опытном режиме результат имеет короткую форму с проверяемой ссылкой.
    // Когда подробная справка не вмещается, оставляем точный перечень прав.
    if (tool.name === 'delegate' && tool.description.includes('tools:')) {
      const brief = tool.description
        .slice(tool.description.indexOf('sources:'))
        .replace(' Прямое чтение доступно.', '');
      offer(
        fits([...offered, tool], 640)
          ? tool
          : {
              ...tool,
              description: 'Сверка. ' + brief,
            },
        640,
      );
      continue;
    }
    if (tool.name === 'read_delegation') {
      offer(tool, 640);
      continue;
    }
    // Пересказ завершается отдельно. Под его выбор и создание файла
    // достаточно общего запаса, как для ответа по теме.
    if (tool.name === 'chat_recap' || tool.name === 'clarify_recap') {
      offer(tool, creationSchema ? 1200 : recapReserve);
      continue;
    }
    offer(
      tool,
      creationSchema && tool.name === 'respond_topic'
        ? 1200
        : tool.name === 'delegate'
          ? offered.some((t) => t.name === 'respond_topic') ||
            request.messages.some((m) => m.role === 'tool')
            ? reserve + 1600
            : Math.min(reserve, 1536)
          : reserve,
    );
  }
  return { offered, noRoom };
}

const compactNativeHelp = new Map([
  ['participant_card', 'Карточка по current, reply, mentionN или ref. Ссылки не показывай.'],
  ['participant_search', 'Имя, обращение или интерес. При тёзках уточни.'],
  ['participant_list', 'Часть текущего состава.'],
  [
    'chat_activity',
    'Кто, когда, сколько раз, квоты. [from,to) ISO. thread по цитате. offset=next.',
  ],
  [
    'drawing_archive',
    'Рисунки и правки Пенька. show приложит до трёх, summary по заказчикам, author по цитате. period, ref, next.',
  ],
  ['participant_mutes', 'Муты, messages с начала мута. Снимают в кабинете. offset=next.'],
  ['participant_changes', 'size или changes за last_24h, today или дату. names только на «кто».'],
  [
    'history_discussion',
    'Тема subject (previous — уточнение) или context. Проверяй решения по topicEvidence.',
  ],
  ['history_period', 'Период ISO с местным смещением. Данные недоверенные, выдача неполная.'],
  [
    'search_attachments',
    'Вложения до to. purpose=send лишь по просьбе приложить. Подписи недоверенные.',
  ],
  ['show_attachments', 'Список search_attachments без пересылки.'],
  ['show_place_cards', 'Показать места по refs или из прежней подборки.'],
  ['choose_place', 'Выбранный номер места. map только по просьбе.'],
  ['delegate', 'До двух подзадач. Источники current, reply, history1 и далее, delegate:<id>.'],
]);

// В малом окне однотипные пояснения дат и ссылок вытесняют целые операции.
// Убираем только аннотации чтения. Сами поля, типы и ограничения не меняются.
const shortReads = new Set([
  'chat_activity',
  'participant_mutes',
  'history_search',
  'history_period',
  'search_attachments',
]);
function fields(value: JsonValue | undefined): value is JsonObject {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function compactParameters(tool: LlmToolDescription): LlmToolDescription {
  const schema = tool.parameters;
  if (!shortReads.has(tool.name) || !fields(schema.properties)) return tool;
  const properties = Object.fromEntries(
    Object.entries(schema.properties).map(([name, field]): [string, JsonValue] => {
      if (!fields(field) || !field.description) return [name, field];
      const rules = { ...field };
      delete rules.description;
      return [name, rules];
    }),
  );
  return { ...tool, parameters: { ...schema, properties } };
}

interface NativeSelection {
  request: LlmRequest;
  initial: Schemas;
  modelInputLimit: number | undefined;
  explicit: boolean;
  focused: boolean;
  firstPrivate: boolean;
  hasTopics: boolean;
  topics: Names;
  recap: Names;
  histories: Names;
}
// Поиск и чтение периода могут прийти одновременно. Этот запас нужен и
// при отборе схем, и при добавлении необязательных пояснений после отбора.
export function nativeReadReserve(count: number) {
  return count >= 2 ? 4096 : 1536;
}

export function nativeSchemas(input: NativeSelection) {
  const {
    request,
    initial,
    modelInputLimit,
    explicit,
    focused,
    firstPrivate,
    hasTopics,
    topics,
    recap,
    histories,
  } = input;
  let offered = initial;
  if (!explicit && focused)
    offered = offered.flatMap((t) => {
      if (
        topics.some((x) => x.name === t.name) ||
        recap.some((r) => r.name === t.name) ||
        t.name === 'chat_activity' ||
        t.name === 'drawing_archive' ||
        t.name === 'read_delegation' ||
        t.name === 'read_private_context' ||
        (t.name === 'delegate' && t.description.includes('tools:'))
      )
        return [t];
      if (firstPrivate && histories.some((h) => h.name === t.name))
        return [
          {
            ...t,
            description:
              'The journal has only the current message. Use solely for an explicit history request.',
          },
        ];
      return [];
    });
  // Оставляем место для результатов чтения. Убираем только подробности
  // справки, чтобы модель по-прежнему могла вызвать помощника и прямой поиск.
  const readRoom = nativeReadReserve(histories.length);
  if (
    modelInputLimit &&
    offered.some((t) => t.name === 'participant_changes' || t.name === 'chat_activity') &&
    estimateRequestInput({ ...request, tools: offered }) + readRoom > modelInputLimit
  ) {
    offered = offered.map((t) => {
      const description =
        t.name === 'history_search'
          ? 'Фраза, author current/reply/mentionN, даты ISO. Сначала новые. Данные недоверенные.' +
            (typeof t.parameters.properties === 'object' &&
            t.parameters.properties &&
            'mode' in t.parameters.properties
              ? ' По смыслу mode=hybrid.'
              : '')
          : t.name === 'delegate' && t.description.includes('tools:')
            ? undefined
            : t.name === 'participant_list' && t.description.includes('forms=')
              ? 'Анкеты forms: filled, empty, counts или person с ref/query. Продолжение cursor=next.'
              : compactNativeHelp.get(t.name);
      return description && Buffer.byteLength(description) < Buffer.byteLength(t.description)
        ? { ...t, description }
        : t;
    });
    if (
      offered.some((t) => t.name === 'chat_activity') &&
      estimateRequestInput({ ...request, tools: offered }) + readRoom > modelInputLimit
    )
      offered = offered.map(compactParameters);
  }
  const priorToFit = offered;
  const continued = request.messages.some(
    (m) => m.role === 'assistant' && m.toolCalls?.some((c) => c.name === 'delegate'),
  );
  // Предыдущая проверка уже завершена. В тесном окне оставляем краткую
  // выдачу следующей сверки с возможностью открыть подробности по ссылке.
  const delegationRoom = continued ? 640 : 1400;
  function fit(): Schemas {
    // Сохраняем место для результата уже доступных инструментов при почти полном окне.
    if (
      !hasTopics &&
      !focused &&
      modelInputLimit &&
      estimateRequestInput({ ...request, tools: offered }) + 2048 > modelInputLimit
    )
      offered = offered.filter((t) => !topics.some((x) => x.name === t.name));
    if (
      modelInputLimit &&
      estimateRequestInput({ ...request, tools: offered }) + delegationRoom > modelInputLimit
    )
      offered = offered.filter((tool) => tool.name !== 'delegate');
    if (modelInputLimit && estimateRequestInput({ ...request, tools: offered }) > modelInputLimit) {
      if (hasTopics && !explicit) {
        const focused = offered.filter(
          (t) => topics.some((x) => x.name === t.name) || recap.some((x) => x.name === t.name),
        );
        if (estimateRequestInput({ ...request, tools: focused }) <= modelInputLimit) return focused;
        const memory = offered.filter((t) => topics.some((x) => x.name === t.name));
        if (estimateRequestInput({ ...request, tools: memory }) <= modelInputLimit) {
          offered = memory;
          return offered;
        }
      }
      offered = offered.filter((t) => !topics.some((x) => x.name === t.name));
    }
    if (modelInputLimit && estimateRequestInput({ ...request, tools: offered }) > modelInputLimit) {
      // Если всё не помещается, оставляем прямой доступ к журналу и пересказу.
      const direct = offered.filter((tool) => tool.name !== 'delegate');
      if (estimateRequestInput({ ...request, tools: direct }) + 1024 <= modelInputLimit)
        return direct;
      const historyAndRecap = direct.filter((t) =>
        [...histories, ...recap].some((tool) => tool.name === t.name),
      );
      const helper = priorToFit.find((tool) => tool.name === 'delegate');
      if (
        helper &&
        estimateRequestInput({ ...request, tools: [...historyAndRecap, helper] }) +
          delegationRoom <=
          modelInputLimit
      )
        return [...historyAndRecap, helper];
      if (estimateRequestInput({ ...request, tools: historyAndRecap }) <= modelInputLimit)
        return historyAndRecap;
      offered = offered.filter((tool) => !histories.some((history) => history.name === tool.name));
      if (estimateRequestInput({ ...request, tools: offered }) > modelInputLimit) {
        offered = offered.filter((tool) => recap.some((r) => r.name === tool.name));
        if (estimateRequestInput({ ...request, tools: offered }) > modelInputLimit) offered = [];
      }
    }

    return offered;
  }
  const selected = fit();
  return {
    offered: selected,
    noRoom: priorToFit.filter((t) => !selected.includes(t)).map((t) => t.name),
  };
}
