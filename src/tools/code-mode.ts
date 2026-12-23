import { toolBatch } from '../contracts/tool-activity';
import { Worker } from 'node:worker_threads';
import type { JsonValue } from '../contracts/json';
import type { LlmToolDescription } from '../llm/types';
import type { RuntimeTool, ToolReply } from './registry';

import { drawingHelp } from './drawing-archive';
import { activityHelp } from './chat-activity';
import { muteHelp } from './mute-status';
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
const maxReads = toolBatch.codeReads;
const contracts: Record<string, string> = {
  read_document:
    'Чтение выбранного файла. Начни с callTool("read_document", {}). query ищет одно слово или заголовок. start продолжает с позиции next. parts содержит места и выдержки.',
  chat_activity: activityHelp,
  drawing_archive: drawingHelp,
  participant_mutes: muteHelp,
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
const searchReads = new Set([
  'web_search',
  'serper_search',
  'tavily_search',
  'product_search',
  'product_compare',
]);
const webReads = new Set([
  ...searchReads,
  'read_web_sources',
  'open_web_page',
  'tavily_extract',
  'tavily_research',
  'product_details',
  'product_reviews',
]);

/** Разрешения уже пересечены с возможностями платформы. Справка не выдаёт схему. */
export function operationGuide(tools: readonly LlmToolDescription[]) {
  const sections: [string, RegExp][] = [
    [
      'Переписка, автор, время и ветка',
      /^(?:history_|read_web_sources|chat_recap|clarify_recap|read_topic|read_selection)/u,
    ],
    ['Показать рисунки, узнать заказчика или статистику за 30 дней', /^drawing_archive$/u],
    ['Кто, когда, сколько, лимиты инструментов', /^chat_activity$/u],
    ['Люди и состав', /^(?:participant_|save_participant)/u],
    ['Файлы и рисунки', /(?:attachment|document|_file|generate_image|make_meme)/u],
    [
      'Публичные факты, новости, места и фото',
      /^(?:web_|serper_|tavily_|open_web|search_facts|get_weather|select_web_evidence)/u,
    ],
    ['Товары', /^product_/u],
    ['Напоминания', /reminder/u],
    [
      'Ответы и действия',
      /^(?:pause_initiative|respond_|send_|react_|reaction_count|remove_reaction|reply_sticker|choose_place|correct_|show_|open_poll|read_poll|close_poll|read_pin|request_pin)/u,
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
  | { kind: 'compute_limit' }
  | { kind: 'failed' }
  | { kind: 'done'; text: string };

export async function runCode(
  source: string,
  signal: AbortSignal,
  read: (operation: string, args: string, current: () => boolean) => Promise<string>,
  duration = 3000,
  onComputeLimit?: () => void,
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
    let deadline = performance.now() + duration;
    let timer = setTimeout(abort, duration);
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
        if (event.kind === 'compute_limit') {
          onComputeLimit?.();
          return finish();
        }
        if (event.kind !== 'read' || pending || ++reads > maxReads) return finish();
        const args = json(event.json);
        if (!args || typeof args !== 'object' || Array.isArray(args)) return finish();
        // Пока исполнитель ждёт выдачу, его программа приостановлена.
        // Сроки проверок страниц, лимит процессора и отмена остаются в силе.
        const suspended = searchReads.has(event.operation);
        const remaining = deadline - performance.now();
        if (remaining <= 0) return finish();
        if (suspended) clearTimeout(timer);
        pending = true;
        void read(event.operation, event.json, () => !closed && !signal.aborted)
          .then((value) => {
            if (closed) return;
            if (suspended) {
              deadline = performance.now() + remaining;
              timer = setTimeout(abort, Math.ceil(remaining));
            }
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
  readonly initial?: readonly LlmToolDescription[];
  readonly document?: true;
  exposed?(tools: readonly LlmToolDescription[]): void;
  issuedRead?(name: string): void;
  direct?(tool: LlmToolDescription): boolean;
  discovered?(tool: LlmToolDescription): void;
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
    const { name, parameters } = tool;
    if (name === 'participant_changes') return movementHelp;
    if (name === 'participant_mutes')
      return 'participant_mutes({ref?,offset?}) → кто в муте, messages с начала мута, next. Снимают только в кабинете';
    if (name === 'read_document')
      return 'read_document(query?:string, start?:integer, limit?:1…8) → parts[].location,text, next';
    const required = Array.isArray(parameters.required) ? parameters.required : [];
    const properties = (parameters.properties ?? {}) as Record<
      string,
      { type: string; enum?: string[] }
    >;
    const fields = Object.entries(properties).map(
      ([key, field]) =>
        key + (required?.includes(key) ? '' : '?') + ':' + (field.enum?.join('|') ?? field.type),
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
      description:
        'Одно точное имя за вызов. Если tools пуст, схема не выдана. Повтори find_tools с одним именем из catalog.',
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
        if (!exact.length) {
          const catalog = operationGuide(available);
          for (const guide of [catalog, available.map((item) => item.name).join(', ')]) {
            const text = JSON.stringify({
              tools: [],
              catalog: guide,
              next: 'find_tools({query: одно точное имя}) по одному на каждую операцию',
            });
            if (!fits || fits(text)) return { text };
          }
          return noRoom;
        }
        const item = exact[0]!;
        const direct = !!port.direct?.(item);
        const action =
          !direct && webReads.has(item.name)
            ? 'Схема получена. Далее через run_code вызови await callTool("' +
              item.name +
              '", args). '
            : '';
        let text = JSON.stringify({
          tools: [
            {
              name: item.name,
              description: action + (contracts[item.name] ?? item.description),
              parameters: item.parameters,
            },
          ],
        });
        if (fits && !fits(text))
          text = JSON.stringify({ tools: [{ name: item.name, parameters: item.parameters }] });
        // Для прямой операции схема будет среди tools следующего запроса.
        // Сокращённая квитанция не разрешает вызов через run_code.
        if (direct && fits && !fits(text)) text = JSON.stringify({ direct: item.name });
        if (fits && !fits(text)) return noRoom;
        port.exposed?.([item]);
        if (direct) port.discovered?.(item);
        else {
          issued.set(item.name, item);
          port.issuedRead?.(item.name);
        }
        return { text };
      },
    },
    {
      name: 'run_code',
      description: initialHelp.length
        ? 'Для приветствия, видимой ветки или цитаты ответь сразу. При неясном имени уточни. Иначе return await callTool(name,args). ' +
          initialHelp.join('; ') +
          (issued.has('participant_search')
            ? '. Человека даже при reply ищи через participant_search, ищи по author=participants[0].ref. Фразы ищи отдельно. history_read — только ref из поиска, не line. Для проекта проверь parents и replies. Верни ref и выдержки. finish=true для ответа.'
            : '. Остальные чтения открой через find_tools. Верни нужные выдержки через return. finish=true для ответа.')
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
        let computeLimit = false;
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
          () => {
            computeLimit = true;
          },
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
        if (text === undefined) {
          const failure = computeLimit
            ? JSON.stringify({
                error: 'code_failed',
                reason: 'compute_limit',
                next: 'Время вычисления истекло. Выбери способ проще, избегай полного перебора.',
              })
            : '{"error":"code_failed"}';
          return fits && !fits(failure) ? noRoom : { text: failure, outcome: 'failed' };
        }
        return { text, ...(args.finish === true && !readFailed && { readyForAnswer: true }) };
      },
    },
  ];
}
