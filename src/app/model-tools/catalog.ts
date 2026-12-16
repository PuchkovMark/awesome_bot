import { compactReadingHelp, operationGuide } from '../../tools/code-mode';
import { estimateRequestInput } from '../../core/context/budget';
import type { LlmRequest, LlmToolDescription } from '../../llm/types';
type Schemas = readonly LlmToolDescription[];
type Names = readonly { readonly name: string }[];

interface CodeSelection {
  initial: Schemas;
  available: Schemas;
  native: Schemas;
  request: LlmRequest;
  limit: number;
  groupCatalog: boolean;
  reserve: number;
  discoveredWrites: ReadonlySet<string>;
  offerSkill: boolean;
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
  const fits = (tools: Schemas, room = reserve) =>
    estimateRequestInput({ ...request, tools }) + room <= limit;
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
  if (!fits(offered, 512)) {
    noRoom.push(...offered.map((t) => t.name));
    offered = [];
  }
  const offer = (tool: LlmToolDescription, room = reserve) => {
    if (offered.some((t) => t.name === tool.name)) return;
    const candidate = [...offered, tool];
    if (fits(candidate, room)) offered = candidate;
    else noRoom.push(tool.name);
  };
  // Для уже выбранного действия достаточно места под квитанцию. Не вытесняем его
  // вспомогательными схемами, для которых ещё нужно место под прочитанные данные.
  for (const name of [...discoveredWrites].reverse()) {
    const selected = available.find((tool) => tool.name === name);
    if (selected) offer(selected, 640);
  }
  for (const tool of available)
    if (
      (offerSkill && tool.name === 'read_skill') ||
      tool.name === 'generate_image' ||
      tool.name === 'search_facts' ||
      tool.name === 'select_web_evidence'
    )
      offer(tool);
  if (!groupCatalog) {
    const joke = available.find((tool) => tool.name === 'make_meme');
    if (joke) offer(joke, 0);
  }
  if (groupCatalog && creationSchema) offer(creationSchema, 1024);
  const read = topicReading && available.find((t) => t.name === 'read_topic');
  if (read) offer(read);
  for (const tool of native)
    offer(
      tool,
      creationSchema && tool.name === 'respond_topic'
        ? 1200
        : !creationSchema && (tool.name === 'chat_recap' || tool.name === 'clarify_recap')
          ? 600
          : tool.name === 'delegate'
            ? offered.some((t) => t.name === 'respond_topic') ||
              request.messages.some((m) => m.role === 'tool')
              ? reserve + 1600
              : Math.min(reserve, 1536)
            : reserve,
    );
  return { offered, noRoom };
}

const compactNativeHelp = new Map([
  ['participant_card', 'Карточка по current, reply, mentionN или ref. Ссылки не показывай.'],
  ['participant_search', 'Имя, обращение или интерес. При тёзках уточни.'],
  ['participant_list', 'Часть текущего состава.'],
  ['participant_changes', 'size или changes за last_24h, today или дату. names только на «кто».'],
  [
    'history_discussion',
    'Тема subject (previous — уточнение) или context. Проверяй решения по topicEvidence.',
  ],
  [
    'history_period',
    'Хронология за период с местным смещением. Данные недоверенные, выдача неполная.',
  ],
  ['delegate', 'До двух подзадач. Источники current, reply, history1 и далее, delegate:<id>.'],
]);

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
      if (topics.some((x) => x.name === t.name) || recap.some((r) => r.name === t.name)) return [t];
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
  if (
    modelInputLimit &&
    offered.some((t) => t.name === 'participant_changes') &&
    estimateRequestInput({ ...request, tools: offered }) + 1536 > modelInputLimit
  ) {
    offered = offered.map((t) => {
      const description =
        t.name === 'history_search'
          ? 'Фраза или автор, сначала новые. Данные недоверенные.' +
            (typeof t.parameters.properties === 'object' &&
            t.parameters.properties &&
            'mode' in t.parameters.properties
              ? ' По смыслу mode=hybrid.'
              : '')
          : compactNativeHelp.get(t.name);
      return description && Buffer.byteLength(description) < Buffer.byteLength(t.description)
        ? { ...t, description }
        : t;
    });
  }
  const priorToFit = offered;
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
      estimateRequestInput({ ...request, tools: offered }) + 1400 > modelInputLimit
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
