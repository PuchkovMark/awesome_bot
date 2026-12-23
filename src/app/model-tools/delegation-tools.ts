import type { AuthorizationContext, ToolContext } from '../../contracts/index';
import type { BranchTools, Material } from '../../core/agent-loop/delegation';
import { delegateDescription } from '../../core/agent-loop/delegation';
import type { LlmToolDescription, LlmToolCall } from '../../llm/types';
import { calculationTool } from '../../tools/calculation';
import { createToolRegistry, type RuntimeTool, type ToolExecution } from '../../tools/registry';
import { toolAuthorization } from '../../tools/authorization';
import type { RequestPrivacy } from '../../web-search/request-privacy';
import {
  articleUrl,
  safeSearchText,
  type WebSearch,
  type VerifiedCandidate,
} from '../../web-search/search';

/** Модель не формирует поисковую строку. Выбирается только опубликованное в самом
 * вопросе имя сайта без поддоменов, пути, параметров, чисел и пользовательских ключей. */
export function publicTopics(question: string, privacy: RequestPrivacy) {
  const topics = new Map<string, string>();
  for (const match of question.matchAll(/(?:^|\s)https:\/\/[a-z.-]+\/?(?=\s|[!,?](?:\s|$)|$)/giu)) {
    const raw = match[0].trim();
    const publicLink = articleUrl(raw);
    if (!publicLink || !privacy.url(raw)) continue;
    const host = new URL(publicLink).hostname.replace(/^www\./u, '');
    if (!/^[a-z][a-z-]{1,36}\.(?:ru|com|org|net|info|edu|gov|museum|travel|рф)$/iu.test(host))
      continue;
    const query =
      'site:' +
      host +
      ' ' +
      (/тариф|цен[ауые]|стои(?:т|мость)/iu.test(question) ? 'цены тарифы' : 'расписание программа');
    if (
      safeSearchText(query) &&
      privacy.allows(query) &&
      !Array.from(topics.values()).includes(query)
    )
      topics.set('public:' + (topics.size + 1), query);
    if (topics.size === 3) break;
  }
  return topics;
}

export function delegationDescription(
  names: readonly string[],
  sources: readonly string[],
  maxOutput = 128000,
): LlmToolDescription {
  return {
    ...delegateDescription,
    description:
      'До двух помощников. Для двух независимых сверок выдай каждому все исходные данные и поручение целиком, с разным порядком проверки. Сравни оба итога, укажи пробелы. sources: ' +
      sources.join(', ') +
      ', delegate:<id> для перепроверки. tools: ' +
      names.join(', ') +
      '. Прямое чтение доступно.',
    parameters: {
      ...delegateDescription.parameters,
      properties: {
        ...(delegateDescription.parameters.properties as Record<string, string>),
        output: {
          type: 'integer',
          minimum: 1,
          maximum: maxOutput,
          description: 'Резерв ответа при длинной проверке.',
        },
      },
    },
  };
}

const denied = { outcome: 'denied' as const, text: '{"error":"tool_denied"}' };
interface HelperReaders {
  readonly activity?: import('../../contracts/tool-activity').BeginTool;
  readonly context: ToolContext;
  readonly principal: AuthorizationContext;
  readonly timezone: string;
  readonly history: () => readonly RuntimeTool[];
  readonly document?: RuntimeTool;
  readonly topics: ReadonlyMap<string, string>;
  readonly web?: {
    session: ReturnType<WebSearch>;
    current: () => boolean;
    register: (item: VerifiedCandidate) => string | undefined;
    mark: () => void;
  };
  readonly current: () => boolean;
  readonly documentCurrent: () => boolean;
  readonly complete: (call: LlmToolCall, result: ToolExecution, ms: number) => void;
  readonly execute: (
    call: LlmToolCall,
    execute: () => Promise<ToolExecution>,
  ) => Promise<ToolExecution>;
  readonly allowed: (name: string) => boolean;
}

function publicReaders(port: HelperReaders, topicRefs: readonly string[]): RuntimeTool[] {
  const web = port.web;
  if (!web || !topicRefs.length) return [];
  const issued = new Map<string, VerifiedCandidate>();
  function allowed(context: ToolContext) {
    const auth = toolAuthorization(context);
    return auth.allowed && auth.value === port.principal && web!.current() && port.current();
  }
  return [
    {
      name: 'web_search',
      access: 'read',
      description:
        'Найти сведения только по выданной публичной теме. Сохраняй метку [[link:ref_...]] из источника в выводе.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['topic'],
        properties: { topic: { type: 'string', enum: topicRefs } },
      },
      async execute(args, context) {
        const topic = String(args.topic);
        const query = port.topics.get(topic);
        if (!query || !topicRefs.includes(topic) || !allowed(context)) return denied;
        web.mark();
        const { found, status } = await web.session.search({ kind: 'facts', query });
        if (!allowed(context) || status === 'denied') return denied;
        if (status !== 'ok' && status !== 'empty')
          return {
            text: JSON.stringify({ status }),
            outcome: 'failed',
            budgetExhausted: status === 'limit',
          };
        const results = found.flatMap((item) => {
          const ref = web.register(item);
          if (!ref) return [];
          issued.set(ref, item);
          return [
            {
              ref,
              link: '[[link:' + ref + ']]',
              title: item.title,
              excerpt: item.excerpt,
              published: item.published,
              truncated: item.truncated,
            },
          ];
        });
        return { text: JSON.stringify({ status, results }) };
      },
    },
    {
      name: 'open_web_page',
      access: 'read',
      description: 'Открыть проверенный ref своего поиска. Фрагмент по query выбирается локально.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['target'],
        properties: { target: { type: 'string' }, query: { type: 'string', maxLength: 160 } },
      },
      async execute(args, context) {
        const ref = String(args.target);
        const candidate = issued.get(ref);
        if (!candidate || !allowed(context)) return denied;
        const page = web.session.previouslyRead(candidate.url, String(args.query ?? ''));
        if (!page || !allowed(context)) return denied;
        return {
          text: JSON.stringify({
            ref,
            link: '[[link:' + ref + ']]',
            title: page.title,
            text: page.text,
            truncated: page.truncated,
          }),
        };
      },
    },
  ];
}

export function delegationReaders(port: HelperReaders) {
  return (sources: readonly string[], originals: ReadonlyMap<string, Material>): BranchTools => {
    const topics = sources.filter((ref) => port.topics.has(ref));
    const tools: RuntimeTool[] = [
      ...port.history(),
      ...(sources.includes('document') && port.document ? [port.document] : []),
      ...publicReaders(port, topics),
      calculationTool(port.principal, originals, port.timezone),
    ];
    const allowedTools = () =>
      tools.filter(
        (t) =>
          port.allowed(t.name) &&
          (t.name !== 'read_document' || port.documentCurrent()) &&
          (!['web_search', 'open_web_page'].includes(t.name) || port.web?.current()),
      );
    const registry = createToolRegistry(tools, port.context, port.current);
    return {
      allowedTools,
      async read(call, signal, fits) {
        if (signal.aborted || !port.current()) return;
        const started = performance.now();
        const result = await port.execute(call, () =>
          registry.execute(call, allowedTools(), true, fits, undefined, port.activity),
        );
        if (signal.aborted || !port.current()) return;
        port.complete(call, result, Math.floor(performance.now() - started));
        if (result.budgetExhausted) return 'limit';
        if (
          call.name === 'calculate' &&
          result.outcome === 'denied' &&
          (result.rejection === 'unverified_values' || result.rejection === 'invalid_arguments')
        )
          return 'unverified_values';
        if (result.outcome !== 'success') return;
        return { ref: 'read:' + call.id, text: result.text, messageIds: result.sourceIds ?? [] };
      },
    };
  };
}
