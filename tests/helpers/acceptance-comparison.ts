import { execFileSync } from 'node:child_process';
import { vi } from 'vitest';
import * as counters from '../../src/llm/deepseek-input';
import { deepSeekModel } from '../../src/llm/deepseek-input';
import type { LlmClient, LlmRequest } from '../../src/llm/types';
import { webSearch } from '../../src/web-search/search';
import { articleFor, contextTokens, startAt, stimulus } from '../fixtures/external-acceptance';
import type { Dialogue } from '../fixtures/intent-selection';
import { fixture, mention, peer } from './application-response-fixture';

// Один и тот же проверенный словарь. Для каждого диалога фабрика создаёт свой кэш.
// Повторная загрузка 100 словарей удерживает более 2 ГБ в одном процессе Vitest.
export async function shareDictionary() {
  const factory = await counters.loadDeepSeekCounter(deepSeekModel);
  if (!factory) throw Error('Счётчик недоступен');
  const loader = vi
    .spyOn(counters, 'loadDeepSeekCounter')
    .mockImplementation(async (model) => (model === deepSeekModel ? factory : undefined));
  return { factory, restore: () => loader.mockRestore() };
}

export function revision() {
  return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

// Одинаковое окружение для сравнения и предварительного локального измерения.
// Ключи проверки остаются у наблюдателя. В поиск попадают лишь вымышленные страницы.
export async function observe(
  row: Dialogue,
  clients: { client: LlmClient; auxiliaryClient: LlmClient },
) {
  const task = stimulus(row);
  const article = articleFor(row);
  const searches: string[] = [],
    pages: string[] = [],
    methods: string[] = [];
  let documents = 0;
  let accepted: number | undefined;
  const search = async (q: unknown) => {
    searches.push(JSON.stringify(q));
    return article ? [article] : [];
  };
  const app = await fixture({
    model: deepSeekModel,
    modelContextTokens: contextTokens,
    startAt,
    threshold: 50,
    modelClients: clients,
    beforeVkRequest: async (method, args) => {
      if (
        method === 'messages.markAsRead' &&
        (!accepted ||
          args.peer_id !== peer ||
          args.up_to_cmid !== accepted ||
          Object.keys(args).length !== 2)
      ) {
        methods.push('unscopedRead');
        return;
      }
      methods.push(method);
    },
    documentFetch: async () => {
      documents++;
      return new Response(task.file ?? '');
    },
    webSearch: webSearch({
      serper: search,
      tavily: search,
      read: async (url) => {
        pages.push(url);
        if (!article || url !== article.url) return { kind: 'unavailable' };
        return {
          kind: 'ok',
          url,
          type: 'text/html',
          body: Buffer.from('<p>' + article.excerpt + '</p>'),
        };
      },
    }),
  });
  try {
    app.name(42, task.author);
    const prior = app.submit(task.context, 42);
    await app.journaled(prior);
    // 61f8303c не знает флаг maintainLease. На обеих версиях сдвигаем только часы и аренду.
    app.db
      .prepare('UPDATE queue_lease SET expires_at=max(expires_at,?) WHERE token IS NOT NULL')
      .run(app.start + task.elapsedMs + 30000);
    app.at(task.elapsedMs);
    methods.length = 0;
    const started = performance.now();
    const id = app.submit(
      mention + ' ' + task.question,
      41,
      task.reply ? app.message(prior) : undefined,
      peer,
      false,
      undefined,
      task.file
        ? [
            {
              type: 'doc',
              doc: {
                owner_id: 41,
                id: 47,
                title: 'Отчёт.txt',
                ext: 'txt',
                url: 'https://docs.vk.ru/47',
              },
            },
          ]
        : undefined,
    );
    accepted = id;
    const trace = (await app.trace(id, 95000)).payload;
    const parts = app.sends.map((s) => ({
      text: s.text,
      rightPeer: s.peer_id === peer,
      reply: s.reply_message?.conversation_message_id === id,
      sendId: s.sendId,
      attachments: s.attachments?.length ?? 0,
    }));
    return {
      parts,
      publication: trace.publication.status,
      tools: trace.tools,
      context: trace.context,
      searches,
      pages,
      documents,
      methods,
      elapsedMs: Math.round(performance.now() - started),
    };
  } finally {
    await app.close();
  }
}

export type Observation = Awaited<ReturnType<typeof observe>>;

export function picks(request: LlmRequest) {
  return {
    schemas: request.tools?.map((x) => x.name) ?? [],
    results: request.messages.flatMap((m) => (m.role === 'tool' ? [m.text] : [])),
  };
}
