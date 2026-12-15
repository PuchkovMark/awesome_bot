import { Worker } from 'node:worker_threads';
import type { JsonValue } from '../contracts/json';
import type { LlmToolDescription } from '../llm/types';
import type { RuntimeTool, ToolReply } from './registry';
import { webFocus } from './group-skills';

const movementHelp =
  'participant_changes({subject:"changes",period:"last_24h"|"today"|дата}) → все числа вступлений, уходов и прирост за 1 вызов. Только по явной просьбе назвать людей добавь names ("joined"|"departed"|"left"|"removed"). Для размера {subject:"size"}';
export function compactReadingHelp(tool: LlmToolDescription): LlmToolDescription {
  if (tool.name !== 'run_code' || !tool.description.includes(movementHelp)) return tool;
  return {
    ...tool,
    description: tool.description.replace(
      movementHelp,
      'participant_changes({subject:"changes",period:"last_24h"}) → состав, уходы. names только на «кто»',
    ),
  };
}
const maxSource = 8192;
const maxJsonBytes = 8192;
const maxReads = 8;
const operationTerms: Record<string, RegExp> = {
  generate_image:
    /нарис|рисов|рисунок|созда.*(?:фото|изображ|картин)|сгенер|генерац|иллюстрац|draw|paint|generat/iu,
  read_action_status:
    /что.*(?:сделан|выполн|остал)|статус|квитанц|ход работ|подтвержден|progress|status/iu,
  read_skill: /навык|инструкц|skill/iu,
  save_participant_profile: /анкет|вбей|запи[сш]|сохран|добав.*профил|profile|questionnaire/iu,
  list_my_reminders: /напом|запланир|remind|schedul/iu,
  create_reminder: /напом|назнач|remind|schedul/iu,
  create_group_reminder: /напом|всем|remind|schedul/iu,
  web_search: /веб|интернет|сеть|актуальн|картинк|фото|web|online/iu,
  serper_search: /serper|места|место|адрес|новост|картинк|фото/iu,
  tavily_search: /tavily|выдержк|сравни|публикаци|новост|углубл/iu,
  tavily_extract: /извлеки|извлеч|фрагмент.{0,24}страниц|extract/iu,
  tavily_research: /исследовани|исследуй|research/iu,
  open_web_page: /страниц|ссылк|сайт|page|url|link/iu,
  read_document: /документ|файл|вложени|pdf|office|attachment|document|file/iu,
  participant_changes:
    /состав|числен|вош[её]|вступ|уш[её]|выш(?:ел|ла|ли)|выход(?!н)|покин|исключ|прирост|приш[её]|сколько (?:людей|человек)|membership|depart|leave|join/iu,
  participant_search: /участник|люд|человек|автор|имен|имя|person|participant|author|name/iu,
  participant_card: /карточк|профил|кто такой|public|card|profile/iu,
  history_search:
    /истори|сообщени|переписк|решил|обсуждал|искать|поиск|писал|слов|фраз|history|search|message/iu,
  history_period: /период|дат|вчера|дн[ия]|день|period|date/iu,
  history_read: /ветк|дочит|подроб|ответ|thread|read|detail/iu,
  command_help: /команд|справ|помощ|расход|профил|как |command|help|usage/iu,
};
const contracts: Record<string, string> = {
  read_document:
    'Чтение выбранного файла. Начни с callTool("read_document", {}). query ищет одно слово или заголовок. start продолжает с позиции next. parts содержит места и выдержки.',
  participant_changes:
    'Состав и прирост беседы из наблюдений. size для числа участников. changes за period (last_24h, today, yesterday, дата). departed — все уходы, left — добровольные, removed — исключения. names только на «кто». При пробелах укажи подтверждённый минимум. Не делай вывод по переписке.',
  participant_search:
    'Поиск человека. При однозначном совпадении используй participants[0].ref в author. При clarify уточни человека.',
  participant_card:
    'Публичная карточка по ref из поиска, current, reply или mentionN. Результат participants[].facts.',
  history_search:
    'Поиск фразы. Для пересказа своими словами используй mode=hybrid, если доступен. author принимает ref из поиска человека, reply или mentionN. Для разных фраз сделай отдельные чтения. Результат messages[].text и messages[].ref.',
  history_period:
    'Чтение между from и to с фильтром author. Результат messages[].text и messages[].ref.',
  history_read:
    'Прочитать ref, parents родителей и replies ответов (вместе до 12). Связи messages[].replyTo указывают на ref.',
  command_help:
    'Справка для автора. В ответе приведи точную команду из entries[].syntax и способ применения из usage.',
};
const webReads = new Set([
  'web_search',
  'serper_search',
  'tavily_search',
  'open_web_page',
  'tavily_extract',
  'tavily_research',
  'product_search',
  'product_compare',
  'product_details',
  'product_reviews',
]);

function productOperation(text: string) {
  if (/отзыв|жалуются|что пишут|недостатк/iu.test(text)) return 'product_reviews';
  if (/сравн|дешевле|разниц/iu.test(text)) return 'product_compare';
  if (/карточк|детал|характеристик|цен[ауые]|наличи|доставк/iu.test(text)) return 'product_details';
  return 'product_search';
}

/** Разрешения уже пересечены с возможностями платформы. Справка не выдаёт схему. */
export function operationGuide(tools: readonly LlmToolDescription[]) {
  const sections: [string, RegExp][] = [
    [
      'Переписка, автор, время и ветка',
      /^(?:history_|chat_recap|clarify_recap|read_topic|read_selection)/u,
    ],
    ['Люди и состав', /^(?:participant_|save_participant)/u],
    ['Файлы и рисунки', /(?:attachment|document|_file|generate_image)/u],
    ['Публичные факты, новости, места и фото', /^(?:web_|serper_|tavily_|open_web)/u],
    ['Товары', /^product_/u],
    ['Напоминания', /reminder/u],
    [
      'Ответы и действия',
      /^(?:respond_|send_|react_|reaction_count|remove_reaction|reply_sticker|choose_place|correct_|show_|open_poll|read_poll|close_poll|read_pin|request_pin)/u,
    ],
    ['Справка и помощь', /.+/u],
  ];
  const groups = new Map<string, string[]>();
  for (const { name } of tools) {
    const title = sections.find(([, pattern]) => pattern.test(name))?.[0];
    if (!title) continue;
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title)!.push(name);
  }
  return [...groups].map(([label, names]) => label + ' — ' + names.join(', ')).join('. ');
}

function matchingTools(available: readonly LlmToolDescription[], query: string, question?: string) {
  // Имена не ищем как подстроки. В частности, недоступный tavily_search не
  // должен открывать history_search из-за слова search.
  const words: string[] =
    query.toLowerCase().match(/[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*/gu) ?? [];
  const named = available.filter((tool) => words.includes(tool.name));
  if (named.length || words.some((word) => word.includes('_'))) return named;
  const focus =
    webFocus(query) ??
    (question &&
    /карточк|детал|сравн|цен[ауые]|второ/iu.test(query) &&
    !/участник|профил|человек/iu.test(query)
      ? webFocus(question)
      : undefined);
  const draw = operationTerms.generate_image!.test(query);
  if (draw) return available.filter((tool) => tool.name === 'generate_image');
  if (focus === 'product-search') {
    const preferred = productOperation(query);
    return available
      .filter((tool) => tool.name === preferred || tool.name === 'web_search')
      .sort((a, b) => Number(b.name === preferred) - Number(a.name === preferred));
  }
  return available.filter(({ name }) => {
    if (focus && name === 'web_search') return true;
    if (focus && !webReads.has(name)) return false;
    return operationTerms[name]?.test(query);
  });
}

function describe(tool: LlmToolDescription) {
  const fields = (tool.parameters.properties ?? {}) as Record<
    string,
    {
      type: string;
      enum?: string[];
    }
  >;
  return {
    name: tool.name,
    description: contracts[tool.name] ?? tool.description,
    args: Object.fromEntries(
      Object.entries(fields).map(([name, field]) => [
        name,
        field.enum ?? (name === 'from' || name === 'to' ? 'ISO 8601 со смещением' : field.type),
      ]),
    ),
    ...(Array.isArray(tool.parameters.required) && tool.parameters.required.length
      ? { required: tool.parameters.required }
      : {}),
  };
}

function json(text: string): JsonValue {
  if (Buffer.byteLength(text) > maxJsonBytes) throw Error('json_size');
  const parsed: JsonValue = JSON.parse(text);
  function check(value: JsonValue, depth: number): void {
    if (depth > 12 || (typeof value === 'number' && !Number.isFinite(value)))
      throw Error('json_value');
    if (value !== null && typeof value === 'object')
      for (const item of Object.values(value)) check(item, depth + 1);
  }
  check(parsed, 0);
  return parsed;
}

type GuestEvent =
  | { kind: 'read'; operation: string; json: string }
  | { kind: 'failed' }
  | { kind: 'done'; text: string };

export async function runCode(
  source: string,
  signal: AbortSignal,
  read: (operation: string, args: string, current: () => boolean) => Promise<string>,
  duration = 3000,
): Promise<string | undefined> {
  if (signal.aborted || Buffer.byteLength(source) > maxSource) return;
  const suffix = import.meta.url.endsWith('.ts') ? '.ts' : '.js';
  return new Promise((resolve) => {
    const worker = new Worker(new URL('code-mode-worker' + suffix, import.meta.url), {
      workerData: { source, duration },
      execArgv: [],
      env: {},
    });
    let closed = false;
    let reads = 0;
    let pending = false;
    function finish(result?: string) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      void worker.terminate().catch(() => {});
      resolve(result);
    }
    const abort = () => finish();
    const timer = setTimeout(abort, duration);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    worker.on('error', abort);
    worker.on('exit', abort);
    worker.on('message', (event: GuestEvent) => {
      if (closed) return;
      try {
        if (event.kind === 'done' && !pending) {
          json(event.text);
          return finish(event.text);
        }
        if (event.kind !== 'read' || pending || ++reads > maxReads) return finish();
        const args = json(event.json);
        if (!args || typeof args !== 'object' || Array.isArray(args)) return finish();
        pending = true;
        void read(event.operation, event.json, () => !closed && !signal.aborted)
          .then((value) => {
            if (closed) return;
            json(value);
            pending = false;
            worker.postMessage(value);
          })
          .catch(abort);
      } catch {
        finish();
      }
    });
  });
}

export function codeModeTools(port: {
  readonly help: boolean;
  readonly groupCatalog?: boolean;
  readonly initial?: readonly LlmToolDescription[];
  readonly question?: string;
  readonly topic?: string;
  readonly document?: true;
  readonly reminders?: boolean;
  exposed?(tools: readonly LlmToolDescription[]): void;
  discovered?(tool: LlmToolDescription): boolean;
  schemas(): Promise<readonly LlmToolDescription[]>;
  current(): boolean;
  signal(): AbortSignal;
  execute(
    name: string,
    args: string,
    issued: readonly LlmToolDescription[],
    current: () => boolean,
  ): Promise<ToolReply>;
}): readonly RuntimeTool[] {
  port.exposed?.(port.initial ?? []);
  const issued = new Map((port.initial ?? []).map((tool) => [tool.name, tool]));
  const initialHelp = (port.initial ?? []).map((tool) => {
    const { name, args, required } = describe(tool);
    if (name === 'participant_changes') return movementHelp;
    const fields = Object.entries(args).map(
      ([key, type]) =>
        key +
        (required?.includes(key) ? '' : '?') +
        ':' +
        (Array.isArray(type) ? type.join('|') : type),
    );
    const output =
      name === 'participant_search'
        ? 'participants[].ref, clarify'
        : name === 'history_read'
          ? 'messages[].text'
          : 'messages[].ref,text,author';
    return name + '(' + fields.join(',') + ') → ' + output;
  });
  const noRoom: ToolReply = { text: '{}', outcome: 'failed', budgetExhausted: true };
  return [
    {
      name: 'find_tools',
      description: port.groupCatalog
        ? 'Укажи точное имя операции для получения схемы. Свободный запрос возвращает только общую справку.'
        : port.reminders
          ? 'Найди операцию для просьбы о напоминаниях. Назначение вызывается отдельно, чтение через run_code.'
          : port.document
            ? 'Для вопроса о выбранном файле сначала найди read_document. Затем прочитай файл через run_code и используй его текст.'
            : port.help
              ? `Первый вызов для справки о командах.${port.topic ? ` Подходящая тема — «${port.topic}».` : ''}`
              : 'Найди дополнительные операции чтения по названию или назначению.',
      access: 'read',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['query'],
        properties: { query: { type: 'string', minLength: 1, maxLength: 256 } },
      },
      async execute(args, _ctx, _call, fits) {
        const query = String(args.query);
        const available = await port.schemas();
        if (!port.current()) return { text: '{"error":"tool_denied"}', outcome: 'denied' };
        const exact = available.filter((tool) => query.trim().toLowerCase() === tool.name);
        if (port.groupCatalog && !exact.length) {
          const catalog = operationGuide(available);
          for (const guide of [catalog, available.map((item) => item.name).join(', ')]) {
            const text = JSON.stringify({ tools: [], catalog: guide });
            if (!fits || fits(text)) return { text };
          }
          return noRoom;
        }
        const matches = exact.length ? exact : matchingTools(available, query, port.question);
        const found: LlmToolDescription[] = [];
        const serialize = () =>
          JSON.stringify({
            tools: found.map((item) => ({
              ...describe(item),
              ...(port.groupCatalog && exact.includes(item) && { parameters: item.parameters }),
            })),
            ...(port.topic && { topic: port.topic }),
            ...(found.some(({ name }) => name === 'participant_search') &&
              found.some(({ name }) => name === 'history_search') && {
                hint: 'В одном run_code получи участника, передай participants[0].ref как author и прочитай каждую нужную фразу отдельно.',
              }),
          });
        for (const item of matches) {
          found.push(item);
          if (found.length > 5 || (fits && !fits(serialize()))) {
            found.pop();
          }
        }
        if (fits && (!fits(serialize()) || (!found.length && matches.length))) return noRoom;
        port.exposed?.(found);
        for (const item of found) if (!port.discovered?.(item)) issued.set(item.name, item);
        return { text: serialize() };
      },
    },
    {
      name: 'run_code',
      description: initialHelp.length
        ? 'Для приветствия, видимой ветки или цитаты ответь сразу. При неясном имени уточни. Иначе return await callTool(name,args). ' +
          initialHelp.join('; ') +
          '. Человека даже при reply ищи через participant_search, ищи по author=participants[0].ref. Фразы ищи отдельно. history_read — только ref из поиска, не line. Для проекта проверь parents и replies. Верни ref и выдержки. finish=true для ответа.'
        : 'Выполни чтения в одной async-функции через await callTool(name,args). Верни нужные выдержки через return. finish=true завершает чтение. Сначала вызови find_tools.',
      access: 'read',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['code'],
        properties: {
          code: { type: 'string', minLength: 1, maxLength: maxSource },
          finish: { type: 'boolean', description: 'true, если это все чтения для ответа.' },
        },
      },
      async execute(args, _context, _call, fits) {
        if (!issued.size) return { text: '{"error":"discover_first"}', outcome: 'denied' };
        let overflow = false;
        let readFailed = false;
        const finishedReads: JsonValue[] = [];
        const movements: JsonValue[] = [];
        const returned = await runCode(
          String(args.code),
          port.signal(),
          async (name, parameters, current) => {
            if (!port.current()) return '{"error":"tool_denied"}';
            const result = await port.execute(name, parameters, [...issued.values()], current);
            // Слишком большой следующий ответ не должен выглядеть как
            // успешно завершённый поиск по первым результатам.
            if (result.budgetExhausted || Buffer.byteLength(result.text) > maxJsonBytes) {
              overflow = true;
              throw Error('read_overflow');
            }
            if (name === 'participant_changes' && result.outcome === 'success')
              movements.push(json(result.text));
            if (result.outcome === 'denied' || result.outcome === 'failed') readFailed = true;
            if (
              result.outcome === 'success' &&
              ((port.document && name === 'read_document') || webReads.has(name))
            )
              finishedReads.push(json(result.text));
            return result.text;
          },
          [...issued.keys()].some((name) => webReads.has(name))
            ? 30_000
            : port.document
              ? 28_000
              : undefined,
        );
        if (!port.current()) return { text: '{"error":"tool_denied"}', outcome: 'denied' };
        const reading =
          args.finish === true && finishedReads.length ? JSON.stringify(finishedReads) : undefined;
        const value = returned ?? reading;
        if (value && Buffer.byteLength(value) > maxJsonBytes) return noRoom;
        // Не даём результату вычисления скрыть, какую часть периода удалось проверить.
        const text =
          movements.length && !(movements.length === 1 && JSON.stringify(movements[0]) === value)
            ? JSON.stringify({
                participant_changes: movements,
                ...(value !== undefined && { result: json(value) }),
              })
            : value;
        if (
          overflow ||
          (text !== undefined && (Buffer.byteLength(text) > maxJsonBytes || (fits && !fits(text))))
        )
          return noRoom;
        return text === undefined
          ? { text: '{"error":"code_failed"}', outcome: 'failed' }
          : { text, ...(args.finish === true && !readFailed && { readyForAnswer: true }) };
      },
    },
  ];
}
