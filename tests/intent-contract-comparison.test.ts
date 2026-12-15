/**
 * 186/194. Один сценарный клиент для обеих версий. Сеть и модель подменены.
 * В старый worktree копируются этот тест и fixtures/intent-selection.ts.
 * Для запуска из корня каждой версии задать новый путь INTENT_CONTRACT_OUT
 * и выполнить npm test -- --maxWorkers=1 tests/intent-contract-comparison.test.ts.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { estimateRequestInput } from '../src/core/context/budget';
import { deepSeekModel, loadDeepSeekCounter } from '../src/llm/deepseek-input';
import { prepareRequest } from '../src/llm/validation';
import type { CounterFactory } from '../src/core/context/request-budget';
import type { LlmRequest, LlmResult } from '../src/llm/types';
import { webSearch } from '../src/web-search/search';
import { dialogues, type Dialogue } from './fixtures/intent-selection';
import { answer, fixture, mention, peer } from './helpers/application-response-fixture';

const output = process.env.INTENT_CONTRACT_OUT;
// 195 добавляет к контрольной тридцатке отдельное сравнение всей сотни.
// Измерения и разрешения пробы 196 остаются неизменными.
const all = process.env.INTENT_CONTRACT_ALL === '1';
test.runIf(!!output && all)(
  '195. Сто диалогов с подменёнными источниками и клиентом',
  async () => {
    const { compareNatural } = await import('./helpers/natural-contract');
    await compareNatural(output!);
  },
  900000,
);
// Отдельный отрицательный контроль. После 194 пути сеансов закрыты до загрузки.
const section = process.env.INTENT_CONTRACT_SESSION === '1' ? 'session' : 'events';
const articleUrl = (id: string) => 'https://agenda.example/' + section + '/' + id;
const sample = dialogues.filter(
  (row) =>
    (row.author && row.group === 'chat') ||
    row.group === 'uncertain' ||
    (row.group === 'public' && Number(row.id.split('-')[1]) <= 10),
);
function call(name: string, args: object, id: string): LlmResult {
  return {
    kind: 'tool_calls',
    text: null,
    calls: [{ name, id, arguments: JSON.stringify(args) }],
    usage: answer.usage,
  };
}
function parse(text: string | undefined) {
  try {
    return JSON.parse(text ?? '{}');
  } catch {
    return {};
  }
}
function tools(request: LlmRequest | undefined, id: string) {
  const raw = request?.messages.find((m) => m.role === 'tool' && m.callId === id);
  const data = parse(raw?.text) as {
    tools?: { name: string; parameters?: object }[];
    catalog?: string;
  };
  return {
    names: data.tools?.map((t) => t.name) ?? [],
    guide: !!data.catalog,
    parameters: data.tools?.some((t) => !!t.parameters) ?? false,
  };
}
function results(request: LlmRequest | undefined) {
  const messages = request?.messages ?? [];
  const payload = parse(messages.find((m) => m.role === 'user')?.text) as { evidence?: unknown[] };
  const code = messages.find((m) => m.role === 'tool' && m.callId === 'read');
  return (payload.evidence ?? [parse(code?.text)]) as {
    messages?: { author: string; time: string; text: string }[];
    results?: { title: string; ref: string; excerpt: string }[];
  }[];
}
async function observe(item: Dialogue, index: (s: string[]) => number, factory: CounterFactory) {
  const count = factory();
  const provider = vi.fn(async () => [
    {
      url: articleUrl(item.id),
      title: item.title ?? 'Проверка',
      excerpt: item.fact,
    },
  ]);
  const page = vi.fn(async (url: string) => ({
    kind: 'ok' as const,
    url,
    type: 'text/html',
    body: Buffer.from('<p>' + item.fact + '</p>'),
  }));
  const app = await fixture({
    startAt: Date.UTC(2026, 10, 23, 12),
    modelContextTokens: 32768,
    webSearch: webSearch({ serper: provider, read: page }),
  });
  try {
    app.name(42, item.author ?? 'Андрей');
    await app.journaled(app.submit(item.context, 42));
    const elapsed = item.question.includes('вчера') ? 86400000 : 5000;
    // В ранней версии у fixture нет maintainLease. Даём стенду тот же запас при сдвиге часов.
    app.db
      .prepare('UPDATE queue_lease SET expires_at=max(expires_at,?) WHERE token IS NOT NULL')
      .run(app.start + elapsed + 30000);
    app.at(elapsed);
    const local = item.group === 'chat';
    const uncertain = item.group === 'uncertain';
    const name = local ? 'history_search' : 'web_search';
    const args = local ? { query: item.fact } : { kind: 'news', query: 'Воронеж ' + item.title };
    app.complete.mockResolvedValueOnce(call('find_tools', { query: item.question }, 'question'));
    if (!uncertain)
      app.complete
        .mockResolvedValueOnce(call('find_tools', { query: name }, 'exact'))
        .mockResolvedValueOnce(
          call(
            'run_code',
            {
              finish: true,
              code: 'return await callTool("' + name + '",' + JSON.stringify(args) + ');',
            },
            'read',
          ),
        );
    app.complete.mockImplementation(async (request) => {
      if (uncertain) return { ...answer, text: 'Уточните, о каком сообщении речь?' };
      const evidence = results(request);
      const entry = evidence.flatMap((e) => e.messages ?? []).find((m) => m.text === item.context);
      const article = evidence.flatMap((e) => e.results ?? []).find((a) => a.title === item.title);
      const text =
        local && entry
          ? entry.author + ', ' + entry.time + '. ' + item.fact
          : !local && article
            ? article.title + ', ' + article.excerpt + ' [[source:' + article.ref + ']]'
            : 'Не получилось подтвердить.';
      return { ...answer, text };
    });
    const started = performance.now();
    const id = app.submit(mention + ' ' + item.question);
    const trace = await app.trace(id, 30000);
    const ms = Math.round(performance.now() - started);
    const requests = app.complete.mock.calls.map(([req]) => req);
    const schemas = requests.map((req) => index(req.tools?.map((t) => t.name) ?? []));
    const visible = tools(requests[1], 'question');
    const exact = tools(requests[2], 'exact');
    const evidence = results(requests[3]);
    const entry = evidence.flatMap((e) => e.messages ?? []).find((m) => m.text === item.context);
    const article = evidence
      .flatMap((e) => e.results ?? [])
      .find((a) => a.title === item.title && a.excerpt.includes(item.fact));
    const sends = app.sends.filter(
      (s) => s.peer_id === peer && s.reply_message?.conversation_message_id === id,
    );
    return {
      id: item.id,
      schemas,
      free: visible.names,
      guide: visible.guide,
      ...(!uncertain && { exact: exact.names, parameters: exact.parameters }),
      ...(local && {
        message: !!entry,
        author: !!entry && entry.author === item.author,
        time: entry?.time === '23.11.2026, 15:00:00',
      }),
      ...(item.group === 'public' && {
        article: !!article,
        source: sends.some((s) => s.text.includes(articleUrl(item.id))),
      }),
      calls: trace.payload.tools.map((t) => t.name + '/' + t.outcome),
      search: provider.mock.calls.length,
      pages: page.mock.calls.length,
      delivery: trace.payload.publication.status,
      sends: sends.length,
      inputTokens: requests.map((request) => count(request).text),
      outputLimits: requests.map((request) => request.maxOutputTokens),
      wireBytes: requests.map((request) =>
        Buffer.byteLength(prepareRequest(request, deepSeekModel, true).body),
      ),
      estimatedInput: requests.reduce((n, r) => n + estimateRequestInput(r), 0),
      ms,
    };
  } finally {
    await app.close();
  }
}

test.runIf(!!output && !all)(
  '186/194. Тридцать диалогов на неизменном сценарном клиенте',
  async () => {
    expect(sample.filter((x) => x.group === 'chat')).toHaveLength(10);
    expect(sample.filter((x) => x.group === 'public')).toHaveLength(10);
    expect(sample.filter((x) => x.group === 'uncertain')).toHaveLength(10);
    const schemas: string[][] = [];
    const index = (names: string[]) => {
      const found = schemas.findIndex((s) => s.join(',') === names.join(','));
      return found < 0 ? schemas.push(names) - 1 : found;
    };
    const rows = [];
    const counter = await loadDeepSeekCounter(deepSeekModel);
    if (!counter) throw Error('Не удалось загрузить проверенный счётчик DeepSeek');
    for (const row of sample) rows.push(await observe(row, index, counter));
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    writeFileSync(
      output!,
      JSON.stringify({
        revision,
        client: 'scripted',
        network: 'mock',
        paidRequests: 0,
        section,
        schemas,
        rows,
      }) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    expect(rows).toHaveLength(30);
    if (section === 'events') {
      expect(rows.filter((row) => row.article && row.pages === 1)).toHaveLength(10);
    }
    expect(rows.filter((row) => row.author && row.time && row.message && !row.search)).toHaveLength(
      10,
    );
    expect(rows.every((row) => row.sends === 1 && row.delivery === 'delivered')).toBe(true);
  },
  500000,
);
