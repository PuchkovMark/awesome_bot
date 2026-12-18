import { vi } from 'vitest';
import { lifecycleBackend } from '../../src/storage/lifecycle-store';
import {
  observeDelegation,
  programme,
  programmeUrl,
  type delegationCases,
  type DelegationMode,
  type DelegationVariant,
} from '../../src/evals/delegation';
import type { LlmClient, LlmRequest } from '../../src/llm/types';
import { webSearch } from '../../src/web-search/search';
import { answer, chat, mention, peer } from './application-response-fixture';
import { call, calls, haiku, read, result, task, testDocument, trial } from './delegation-fixture';

type Scene = (typeof delegationCases)[number];
const reply = (text: string) => ({ ...answer, text });
const programRead = 'await callTool("read_document",{query:"Поправка",limit:1})';
const siteRead =
  'await callTool("web_search",{kind:"facts",query:"site:museum.ru расписание программа"})';
function linkFromEvidence(req: LlmRequest) {
  let ref: string | undefined;
  for (const message of req.messages) {
    const text = message.text;
    if (!text) continue;
    const marked = text.match(/\[\[link:(ref_[0-9a-f]{18})\]\]/u);
    if (marked) return marked[1];
    try {
      JSON.parse(text, (_key, item) => {
        if (item?.ref && (item.excerpt || item.title === 'Расписание музея')) ref = item.ref;
        return item;
      });
    } catch {
      /* Возможен обычный текст. */
    }
  }
  return ref;
}
const code = (expression: string) =>
  calls(call('run_code', 'solve', { code: 'return ' + expression + ';', finish: true }));
const show = (query: string) => call('find_tools', 'find' + query, { query });

/** Детерминированная проверка транспорта и маршрута. Ни один ответ подмены
 * не служит свидетельством самостоятельного решения модели. */
function scripted(scene: Scene) {
  let first = true;
  const main: LlmClient = {
    async complete(req) {
      const start = first;
      first = false;
      const available = req.tools?.find((t) => t.name === 'delegate');
      const expanded = !!available?.description.includes('tools:');
      const seen = req.messages.map((m) => m.text ?? '').join('\n');
      switch (scene.id) {
        case 'greeting':
          return reply('Здравствуйте!');
        case 'current':
          return reply('14:20');
        case 'denied':
          return reply('Нет доступа к чужой беседе.');
        case 'lookup':
          return start
            ? code('callTool("history_search",{query:"Маяк"})')
            : reply(seen.includes('зал Б') ? 'Для встречи выбран зал Б.' : 'Не найдено.');
        case 'rounding':
          if (start && expanded) return calls(task('total', ['calculate']));
          return reply(
            !start && !seen.includes('300.38')
              ? 'Не вычислено.'
              : 'Билеты стоят 300,38 руб. Цена экскурсии неизвестна.',
          );
        case 'conflict': {
          if (start && expanded && available?.description.includes('public:1'))
            return calls(
              task('plan', ['read_document'], ['document']),
              task('site', ['web_search'], ['public:1']),
            );
          if (start) return calls(show('read_document'), show('web_search'));
          if (!seen.includes('19:45') && req.tools?.some((t) => t.name === 'run_code'))
            return code('[' + siteRead + ', ' + programRead + ']');
          const ref = linkFromEvidence(req);
          return reply(
            ref && seen.includes('18:10') && seen.includes('19:45')
              ? 'Вместо 18:10 встречу перенесли на 19:45. [[link:' + ref + ']]'
              : 'Недостаточно оснований.',
          );
        }
        case 'correction':
          if (start && expanded) return calls(task('adjusted', ['read_document'], ['document']));
          if (start) return calls(show('read_document'));
          if (!seen.includes('19:45') && req.tools?.some((t) => t.name === 'run_code'))
            return code(programRead);
          return reply(
            seen.includes('19:45') && seen.includes('зал 12')
              ? 'Встреча в 19:45, зал 12.'
              : 'Нет времени.',
          );
        default:
          throw Error('Неизвестный вход.');
      }
    },
  };
  const helper: LlmClient = {
    async complete(req: LlmRequest) {
      const previous = read(req).at(-1);
      const goal = JSON.parse(req.messages[0]!.text!).goal;
      if (!previous) {
        if (goal === 'site') return calls(call('web_search', 'web', { topic: 'public:1' }));
        if (goal === 'total')
          return calls(
            call('calculate', 'cost', {
              operation: 'multiply',
              left: { ref: 'current', quote: '100,125 руб', value: '100.125', unit: 'руб' },
              right: { ref: 'current', quote: '3 человека', value: '3', unit: 'человека' },
            }),
          );
        return calls(
          call(
            'read_document',
            'document',
            goal === 'plan' ? { start: 0, limit: 1 } : { query: 'Поправка', limit: 1 },
          ),
        );
      }
      const { ref, data } = previous;
      const checked = (text: string, quote: string) =>
        result(text, [ref], { evidence: [{ ref, quote }] });
      if (goal === 'total') return checked(data.value + ' руб', data.value);
      if (goal === 'site') return checked('Начало в 19:45. ' + data.results[0].link, '19:45');
      if (goal === 'plan') return checked('Изначально 18:10', '18:10');
      return checked('Встреча в 19:45, зал 12.', '19:45, зал 12');
    },
  };
  return { client: main, auxiliaryClient: helper };
}

export async function compareCase(
  scene: Scene,
  mode: DelegationMode,
  live?: {
    model: string;
    client: LlmClient;
    auxiliaryClient: LlmClient;
    delegationClient?: LlmClient;
  },
  variant?: DelegationVariant,
) {
  const meter = observeDelegation(scene, mode);
  const clients = live ?? scripted(scene);
  const destination = scene.group ? peer : 41;
  let search = 0,
    pages = 0,
    documents = 0;
  const app = await trial({
    delegation: mode,
    toolMode: 'code',
    modelContextTokens: 50_000,
    auxiliaryModel: haiku,
    ...(variant && variant !== 'direct' && { llmEnv: { LLM_DELEGATION_MODEL: variant } }),
    ...(live && { model: live.model, startAt: 'real' }),
    systemPrompt:
      'Ты Пенёк. Ответь кратко по проверенным сведениям. При расхождениях назови основания, при нехватке данных укажи пробел.',
    ...(scene.attachment && {
      documentFetch: async () => {
        documents++;
        return new Response(scene.attachment);
      },
    }),
    ...(scene.id === 'conflict' && {
      webSearch: webSearch({
        serper: async () => {
          search++;
          return [{ url: programmeUrl, title: 'Расписание музея', excerpt: programme }];
        },
        read: async () => {
          pages++;
          return {
            kind: 'ok' as const,
            url: programmeUrl,
            type: 'text/html',
            body: Buffer.from('<p>' + programme + '</p>'),
          };
        },
      }),
    }),
    modelClients: {
      client: meter.wrap('main', clients.client),
      auxiliaryClient: meter.wrap('helper', clients.auxiliaryClient),
      ...(variant &&
        variant !== 'direct' && {
          delegationClient: meter.wrap('helper', live?.delegationClient ?? clients.auxiliaryClient),
        }),
    },
  });
  try {
    if (scene.history)
      await app.storage.messages.append(app.scope, {
        chatId: chat,
        userId: 'vk:73',
        isGroupChat: true,
        role: 'user',
        authorName: 'Саша',
        timestamp: app.start - 6000,
        messageId: 'source',
        text: scene.history,
      });
    const started = performance.now();
    const id = app.submit(
      (scene.group ? mention + ' ' : '') + scene.question,
      41,
      undefined,
      destination,
      false,
      undefined,
      scene.attachment ? [testDocument] : [],
    );
    if (!scene.group)
      await vi.waitFor(() => lifecycleBackend(app.storage).current('vk:41'), {
        timeout: 5000,
        interval: 10,
      });
    const trace = await app.trace(id, live ? 125000 : 10000, destination);
    const sent = app.sends.filter((s) => s.peer_id === destination);
    const info = trace.payload.diagnostics;
    const reads = [...trace.payload.tools, ...(info?.calls ?? [])]
      .filter((t) => t.outcome === 'success')
      .map((t) => t.name);
    const sample = meter.finish({
      text: sent.at(-1)?.text ?? '',
      delivered: sent.length,
      elapsedMs: Math.round(performance.now() - started),
      reads,
      branches: info?.delegation?.filter((b) => b.attempts > 0).length ?? 0,
      documents,
      search,
      pages,
    });
    const branches = info?.delegation ?? [];
    if (variant === 'hy4-flash' && branches.some((b) => b.attempts && b.model !== variant))
      throw Error('Назначение помощника не совпало с запрошенной моделью.');
    return variant
      ? {
          ...sample,
          variant,
          compactions: branches.reduce((sum, b) => sum + (b.compactions ?? 0), 0),
        }
      : sample;
  } finally {
    await app.close();
  }
}
