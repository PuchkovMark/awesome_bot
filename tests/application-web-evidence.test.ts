import { expect, test, vi } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { answer, fixture, mention, until } from './helpers/application-response-fixture';
import { estimateRequestInput } from '../src/core/context/budget';
import { requestMeter } from '../src/contracts/request-meter';
import { webSearch } from '../src/web-search/search';
import type { LlmResult } from '../src/llm/types';

const call = (name: string, args: object, id = name): LlmResult => ({
  kind: 'tool_calls',
  text: null,
  calls: [{ name, id, arguments: JSON.stringify(args) }],
  usage: answer.usage,
});
const model = 'deepseek-v4.1-flash';
const cases = [
  ['direct', 'search_facts', 8, ''],
  ['inspect', 'search_facts', 8, ''],
  ['short', 'web_search', 8, 'return x;'],
  ['chosen', 'web_search', 8, 'return {...x,results:x.results.slice(1,2)};'],
  ['partial', 'web_search', 90, 'return x;'],
  ['long', 'tavily_search', 180, 'return x;'],
  ['one', 'tavily_search', 180, 'return {...x,results:x.results.slice(1,2)};'],
  [
    'repeat',
    'web_search',
    8,
    'return [x,await callTool("web_search",{kind:"facts",query:"расписание музея"})];',
  ],
  [
    'source',
    'web_search',
    8,
    'return {ref:x.results[1].ref,excerpt:x.results[1].excerpt.slice(0,25)};',
  ],
] as const;
test.each(cases)(
  'веб-выдержки %s',
  async (name, tool, size, selection) => {
    const words = ['Маяк', 'Кедр', 'Север'];
    const search = vi.fn(async () =>
      words.map((_title, i) => ({
        url: 'https://museum.example/' + i,
        title: 'Расписание ' + (i + 1),
        excerpt: '',
        published: '2026-12-10',
      })),
    );
    const read = vi.fn(async (url: string) => ({
      kind: 'ok' as const,
      url,
      type: 'text/html',
      body: Buffer.from(
        '<p>' +
          words[Number(url.at(-1))] +
          ' открыт в ' +
          (url.endsWith('1') ? '11:00' : '12:00') +
          '. ' +
          'Аудиогид '.repeat(size) +
          '</p>',
      ),
    }));
    const app = await fixture({
      model,
      modelContextTokens: 128000,
      webSearch: webSearch({ serper: search, tavily: search, read }),
    });
    try {
      const input = JSON.stringify({
        kind: 'facts',
        query: 'расписание музея',
        ...(tool === 'tavily_search' && { depth: 'advanced' }),
      });
      if (name === 'direct')
        app.complete.mockResolvedValueOnce(call('search_facts', { query: 'расписание музея' }));
      else if (name === 'inspect')
        app.complete
          .mockResolvedValueOnce(call('search_facts', { query: 'расписание музея', inspect: true }))
          .mockImplementationOnce(async (request) => {
            const cards = JSON.parse(request.messages.at(-1)!.text!).results;
            const selected = cards.find((card: { excerpt: string }) =>
              card.excerpt.includes('Кедр'),
            );
            return call('select_web_evidence', {
              parts: [{ ref: selected.ref, excerpt: 'Кедр открыт в 11:00.' }],
            });
          });
      else
        app.complete
          .mockResolvedValueOnce(call('find_tools', { query: tool }))
          .mockResolvedValueOnce(
            call('run_code', {
              finish: true,
              code: 'const x=await callTool("' + tool + '",' + input + ');' + selection,
            }),
          );
      app.complete.mockResolvedValue({ ...answer, text: 'Открывается в 11:00.' });
      const start = performance.now();
      const id = app.submit(mention + ' Во сколько музей открыт в субботу?');
      await app.trace(id, 30000);
      const requests = app.complete.mock.calls.map(([req]) => req);
      const last = requests.at(-1)!;
      const data = JSON.parse(last.messages[0]!.text!);
      const text = JSON.stringify(data.evidence ?? []);
      const hits = words.map((word) => text.split(word).length - 1);
      const tokens = requests.map(
        (req) => estimateRequestInput(req) - (req[requestMeter]?.available?.() ? 256 : 0),
      );
      const row = {
        name,
        ms: Math.round(performance.now() - start),
        tokens,
        total: tokens.reduce((a, b) => a + b, 0),
        searches: search.mock.calls.length,
        pages: read.mock.calls.length,
        hits,
        bytes: Buffer.byteLength(text),
        status: data.webResults?.[0]?.status,
      };
      if (process.env.WEB_EVIDENCE_REPORT)
        await writeFile(
          process.env.WEB_EVIDENCE_REPORT + '/' + name + '.json',
          JSON.stringify(row),
        );
      expect(requests).toHaveLength(name === 'direct' ? 2 : 3);
      expect(search).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledTimes(3);
      expect(hits).toEqual(
        ['chosen', 'one', 'source', 'inspect'].includes(name) ? [0, 1, 0] : [1, 1, 1],
      );
      expect(text).toContain('11:00');
      if (name === 'partial' || name === 'long' || name === 'one')
        expect(text).toContain('"truncated":true');
      if (name === 'source') expect(text).not.toContain('Аудиогид Аудиогид');
      if (name === 'inspect') {
        const frame = JSON.stringify(last.messages);
        expect(frame).not.toMatch(/Маяк|Север|Аудиогид/);
        expect(frame).toContain('2026-12-10');
        expect(frame.split('Кедр')).toHaveLength(2);
      }
      expect(text).not.toContain('�');
    } finally {
      await app.close();
    }
  },
  45000,
);

test.each([true, false])(
  'Пенёк оставляет одну проверенную строку, группа %s',
  async (group) => {
    const search = vi.fn(async () =>
      [1, 2].map((i) => ({
        url: 'https://museum.example/' + i,
        excerpt: '',
        title: 'Зал ' + i,
        published: '2026-10-10',
      })),
    );
    const read = vi.fn(async (url: string) => ({
      kind: 'ok' as const,
      url,
      type: 'text/html',
      body: Buffer.from(
        url.endsWith('/1') ? '<p>Архив закрыт.</p>' : '<p>Касса до 17:30. Сувениры в холле.</p>',
      ),
    }));
    const f = await fixture({
      model,
      modelContextTokens: 128000,
      webSearch: webSearch({ serper: search, read }),
    });
    try {
      if (!group) {
        f.submit('Привет', 41, undefined, 41);
        await until(() => expect(f.sends.some((row) => row.peer_id === 41)).toBe(true));
        f.complete.mockClear();
      }
      let keep = '',
        other = '';
      if (group)
        f.complete.mockResolvedValueOnce(
          call('search_facts', { query: 'музей касса', inspect: true }),
        );
      else
        f.complete
          .mockResolvedValueOnce(call('find_tools', { query: 'web_search' }))
          .mockResolvedValueOnce(
            call('run_code', {
              code: 'return await callTool("web_search",{kind:"facts",query:"музей касса"});',
            }),
          );
      f.complete
        .mockImplementationOnce(async (r) => {
          expect(r.tools?.map((t) => t.name)).toContain('select_web_evidence');
          const data = JSON.parse(r.messages.at(-1)!.text!);
          keep = data.results[1].ref;
          other = data.results[0].ref;
          return call('select_web_evidence', {
            parts: [{ ref: keep, excerpt: 'Касса до 17:30.' }],
          });
        })
        .mockImplementationOnce(async (r) => {
          const frame = JSON.stringify(r.messages);
          expect(frame).toContain('2026-10-10');
          expect(frame).toContain(keep);
          expect(frame).not.toContain(other);
          expect(frame).not.toContain('Архив');
          expect(frame).not.toContain('Сувениры');
          expect(frame.split('17:30')).toHaveLength(2);
          return {
            ...answer,
            text: 'Касса до 17:30. [[link:' + keep + ']] [[link:' + other + ']]',
          };
        });
      const peer = group ? 2000000041 : 41;
      const id = f.submit((group ? mention : '') + ' До скольких касса?', 41, undefined, peer);
      await f.trace(id, 20000, peer);
      expect(f.sends.at(-1)?.text).toContain('https://museum.example/2');
      expect(f.sends.at(-1)?.text).not.toContain('https://museum.example/1');
      expect(search).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      await f.close();
    }
  },
  30000,
);

test('на приветствие прямой поиск доступен без обращения к сети и второй модели', async () => {
  const search = vi.fn(async () => []);
  const app = await fixture({
    model,
    modelContextTokens: 128000,
    webSearch: webSearch({ serper: search }),
  });
  try {
    app.complete.mockResolvedValueOnce({ ...answer, text: 'Привет!' });
    await app.trace(app.submit(mention + ' Привет!'), 20000);
    expect(search).not.toHaveBeenCalled();
    expect(app.complete).toHaveBeenCalledOnce();
    const request = app.complete.mock.calls[0]![0];
    const names = request.tools?.map((t) => t.name);
    expect(names).toContain('search_facts');
    expect(names).not.toContain('select_web_evidence');
    const without = { ...request, tools: request.tools!.filter((t) => t.name !== 'search_facts') };
    const margin = request[requestMeter]?.available?.() ? 256 : 0;
    const total = estimateRequestInput(request) - margin;
    const base = estimateRequestInput(without) - margin;
    expect(total).toBeGreaterThan(base);
    if (margin) expect(total - base).toBeLessThan(130);
    if (process.env.WEB_EVIDENCE_REPORT)
      await writeFile(
        process.env.WEB_EVIDENCE_REPORT + '/greeting.json',
        JSON.stringify({
          name: 'greeting',
          base,
          total,
          delta: total - base,
          unit: margin ? 'tokens' : 'bytes',
          searches: search.mock.calls.length,
        }),
      );
  } finally {
    await app.close();
  }
}, 30000);

test.each([true, false])(
  'после усечённого search_facts можно дочитать страницу, группа %s',
  async (group) => {
    const search = vi.fn(async () => [
      { url: 'https://cinema.example/film', title: 'Спутник 2026', excerpt: '2026' },
    ]);
    const read = vi.fn(async (url: string) => ({
      kind: 'ok' as const,
      url,
      type: 'text/html',
      body: Buffer.from(
        '<h1>Кино Спутник 2026</h1><p>Описание картины</p>' +
          '<p>Длинный текст.</p>'.repeat(120) +
          '<p>Премьера</p><p>18 декабря (Мир)</p><p>Сеансы в России не опубликованы.</p>',
      ),
    }));
    const f = await fixture({
      model,
      modelContextTokens: 128000,
      webSearch: webSearch({ serper: search, read }),
    });
    try {
      if (!group) {
        f.submit('Привет', 41, undefined, 41);
        await until(() => expect(f.sends.some((row) => row.peer_id === 41)).toBe(true));
        f.complete.mockClear();
      }
      let ref = '';
      f.complete
        .mockResolvedValueOnce(call('search_facts', { query: 'кино Спутник 2026' }))
        .mockImplementationOnce(async (r) => {
          const card = JSON.parse(r.messages.at(-1)!.text!).results[0];
          ref = card.ref;
          return call('find_tools', { query: 'open_web_page' });
        })
        .mockImplementationOnce(async () =>
          call('run_code', {
            code:
              'return await callTool("open_web_page",' +
              JSON.stringify({ target: ref, query: 'Премьера' }) +
              ');',
            finish: true,
          }),
        )
        .mockImplementationOnce(async () => ({
          ...answer,
          text: 'Мировая премьера 18 декабря [[source:' + ref + ']]. Даты для России пока нет.',
        }));
      const peer = group ? 2000000041 : 41;
      await f.trace(
        f.submit(
          (group ? mention : '') + ' Когда премьера фильма Спутник в мире и в России?',
          41,
          undefined,
          peer,
        ),
        30000,
        peer,
      );
      const requests = f.complete.mock.calls.map(([r]) => r);
      expect(requests[1]?.tools?.map((t) => t.name)).toContain('find_tools');
      expect(JSON.stringify(requests[1]?.messages)).not.toContain('18 декабря');
      expect(JSON.stringify(requests[3]?.messages)).toContain('18 декабря (Мир)');
      expect(f.sends.at(-1)?.text).toBe('Мировая премьера 18 декабря. Даты для России пока нет.');
      expect(search).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledOnce();
    } finally {
      await f.close();
    }
  },
  45000,
);
