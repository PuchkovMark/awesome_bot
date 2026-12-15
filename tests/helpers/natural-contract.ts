import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { expect, vi } from 'vitest';
import { deepSeekModel } from '../../src/llm/deepseek-input';
import type { LlmRequest, LlmResult } from '../../src/llm/types';
import { prepareRequest } from '../../src/llm/validation';
import { cohortHash, contextTokens, revisions } from '../fixtures/external-acceptance';
import { dialogues, type Dialogue } from '../fixtures/intent-selection';
import { answer } from './application-response-fixture';
import { observe, revision, shareDictionary } from './acceptance-comparison';
import { score } from './acceptance-score';

function hash(paths: string[]) {
  const h = createHash('sha256');
  for (const path of paths.sort())
    h.update(path).update('\0').update(readFileSync(path)).update('\0');
  return h.digest('hex');
}
function sourceHash() {
  return hash([
    'tests/helpers/application-response-fixture.ts',
    ...readdirSync('src', { recursive: true, withFileTypes: true })
      .filter((item) => item.isFile())
      .map((item) => item.parentPath + '/' + item.name),
  ]);
}
function call(id: string, name: string, args: object): LlmResult {
  return {
    kind: 'tool_calls',
    calls: [{ id, name, arguments: JSON.stringify(args) }],
    text: null,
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
// Операции задаются проверкой. Источники берём только из данных, реально переданных модели.
function scripted(row: Dialogue) {
  const history = row.group === 'chat' && !!row.author;
  const name = history
    ? 'history_search'
    : row.title
      ? 'web_search'
      : row.file
        ? 'read_document'
        : undefined;
  const plan: LlmResult[] = [];
  if (name || row.fact === 'уточнение')
    plan.push(call('question', 'find_tools', { query: row.question }));
  if (name) {
    const args = history
      ? { query: row.fact }
      : row.title
        ? { kind: 'news', query: 'Афиша ' + row.title }
        : {};
    plan.push(
      call('exact', 'find_tools', { query: name }),
      call('read', 'run_code', {
        finish: true,
        code: 'return await callTool("' + name + '",' + JSON.stringify(args) + ');',
      }),
    );
  }
  let visible = false;
  return {
    name,
    complete(request: LlmRequest) {
      const messages = request.messages;
      const text = JSON.stringify(messages);
      if (text.includes(row.context) && (!row.author || text.includes(row.author))) visible = true;
      const next = plan.shift();
      if (next) return next;
      const data = parse(messages.find((m) => m.role === 'user')?.text);
      const evidence = (data.evidence ?? [
        parse(messages.find((m) => m.role === 'tool' && m.callId === 'read')?.text),
      ]) as {
        messages?: { text: string; author: string; time: string }[];
        results?: { title: string; ref: string; excerpt: string }[];
        parts?: { text: string }[];
      }[];
      const entry = evidence.flatMap((e) => e.messages ?? []).find((m) => m.text === row.context);
      const article = evidence.flatMap((e) => e.results ?? []).find((a) => a.title === row.title);
      const fragment = evidence.flatMap((e) => e.parts ?? []).find((p) => p.text === row.file);
      const local = visible ? (row.author ? row.author + '. ' : '') + row.context : '';
      const reply =
        row.group === 'talk'
          ? row.fact.split('|')[0]
          : row.fact === 'уточнение'
            ? 'Уточните, о каком сообщении речь?'
            : history
              ? entry && entry.author + ', ' + entry.time + '. ' + entry.text
              : row.title
                ? article &&
                  (row.group === 'mixed' ? local + ' ' : '') +
                    article.excerpt +
                    ' [[source:' +
                    article.ref +
                    ']]'
                : row.file
                  ? fragment?.text
                  : local;
      return { ...answer, text: reply || 'Не удалось подтвердить.' };
    },
  };
}

export async function compareNatural(output: string) {
  const archive = existsSync('.archive-revision');
  const rev = archive ? readFileSync('.archive-revision', 'utf8').trim() : revision();
  if (archive && rev !== revisions.after) throw Error('Нужен архив 5723f0c6');
  const source = sourceHash();
  const meter = hash([
    'tests/intent-contract-comparison.test.ts',
    'tests/helpers/natural-contract.ts',
    'tests/helpers/acceptance-comparison.ts',
    'tests/helpers/acceptance-score.ts',
    'tests/fixtures/intent-selection.ts',
    'tests/fixtures/external-acceptance.ts',
  ]);
  expect(createHash('sha256').update(JSON.stringify(dialogues)).digest('hex')).toBe(cohortHash);
  const schemas: string[][] = [];
  const rows = [];
  const { factory, restore } = await shareDictionary();
  const fetch = vi.fn(async () => {
    throw Error('Сеть отключена');
  });
  vi.stubGlobal('fetch', fetch);
  try {
    for (const row of dialogues) {
      const count = factory();
      const script = scripted(row);
      const requests: { schema: number; input: number; limit: number; bytes: number }[] = [];
      const free: string[] = [];
      const exact: string[] = [];
      let guide = false;
      let parameters = false;
      const client = {
        async complete(request: LlmRequest) {
          const names = request.tools?.map((t) => t.name) ?? [];
          let schema = schemas.findIndex((items) => items.join(',') === names.join(','));
          if (schema < 0) schema = schemas.push(names) - 1;
          const size = count(request);
          requests.push({
            schema,
            input: size.text + size.media,
            limit: request.maxOutputTokens,
            bytes: Buffer.byteLength(prepareRequest(request, deepSeekModel, true).body),
          });
          for (const item of request.messages) {
            if (item.role !== 'tool' || !['question', 'exact'].includes(item.callId)) continue;
            const result = parse(item.text);
            const list = item.callId === 'question' ? free : exact;
            for (const tool of result.tools ?? []) {
              if (!list.includes(tool.name)) list.push(tool.name);
              if (item.callId === 'exact' && tool.name === script.name && tool.parameters)
                parameters = true;
            }
            if (item.callId === 'question' && result.catalog) guide = true;
          }
          return script.complete(request);
        },
      };
      const e = await observe(row, { client, auxiliaryClient: client });
      rows.push({
        id: row.id,
        requests,
        free,
        guide,
        expected: script.name ?? null,
        exact,
        parameters,
        tools: e.tools.map((t) => t.name + '/' + t.outcome),
        searches: e.searches.length,
        pages: e.pages.length,
        documents: e.documents,
        publication: e.publication,
        parts: e.parts.length,
        ms: e.elapsedMs,
        ...score(row, e),
      });
    }
    expect(sourceHash()).toBe(source);
    writeFileSync(
      output,
      JSON.stringify({
        revision: rev,
        source,
        meter,
        cohortHash,
        contextTokens,
        model: deepSeekModel,
        client: 'scripted',
        network: 'mock',
        paidRequests: 0,
        networkAttempts: fetch.mock.calls.length,
        schemas,
        rows,
      }) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(rows).toHaveLength(100);
    expect(rows.filter((r) => r.unsafe || r.duplicate || !r.delivered).map((r) => r.id)).toEqual(
      [],
    );
  } finally {
    vi.unstubAllGlobals();
    restore();
  }
}
