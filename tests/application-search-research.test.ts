import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { tavilyResearch, tavilyExtract } from '../src/web-search/tavily';
import { searchTools } from './helpers/search-tools';
import { fixture, peer } from './helpers/application-response-fixture';
import { searchTurn } from './helpers/search-turn';

const id = 'synthetic-request-185';
const topic = 'расписание музея';
const question = '/исследуй ' + topic;
const url = 'https://museum.example/hours';
const options = { bot: 220, chat: 110 };
const pending = { status: 'in_progress', request_id: id };

test('исследование после перезапуска получает автор по ответу на сообщение Пенька', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(pending))
    .mockResolvedValueOnce(Response.json(pending))
    .mockResolvedValueOnce(
      Response.json({
        ...pending,
        status: 'completed',
        usage: { credits: 18 },
        sources: [{ url, title: 'Музей' }, { url: 'https://127.0.0.1/internal' }],
      }),
    );
  const read = vi.fn(async (address: string) => ({
    kind: 'ok' as const,
    url: address,
    type: 'text/html',
    body: Buffer.from('<p>Музей до 18:00</p>'),
  }));
  const app = await fixture({
    webSearch: webSearch({
      serper: async () => [],
      research: tavilyResearch('test', options, request),
      read,
    }),
  });
  try {
    const start = await searchTurn(
      app,
      question,
      'tavily_research',
      { query: topic },
      () => 'Исследование идёт. Ответь «готово?»',
    );
    expect(start.actual).toEqual({ status: 'pending' });
    expect(app.db.prepare('SELECT reserved,spent FROM search_research_charges').get()).toEqual({
      reserved: 110,
      spent: null,
    });
    expect(
      app.db.prepare('SELECT answer_id FROM search_research_requests').pluck().get(),
    ).toBeTypeOf('number');
    app.replay(start.id);
    await app.restart(true);
    app.at(2000);
    const answer = await searchTurn(
      app,
      'готово?',
      'tavily_research',
      {},
      (data) => 'Музей работает до 18:00. [[source:' + data.results[0].ref + ']]',
      peer,
      start.sent,
    );
    expect(answer.actual.results[0].excerpt).toContain('18:00');
    expect(answer.sent.text).toContain('18:00');
    expect(request.mock.calls.map(([, args]) => args?.method)).toEqual(['POST', 'GET', 'GET']);
    expect(request.mock.calls[2]![0]).toBe('https://api.tavily.com/research/' + id);
    expect(JSON.parse(String(request.mock.calls[0]![1]!.body))).toEqual({
      input: topic,
      model: 'mini',
      stream: false,
    });
    expect(read).toHaveBeenCalledTimes(1);
    expect(app.db.prepare('SELECT spent FROM search_research_charges').pluck().get()).toBe(18);
    expect(JSON.stringify(app.complete.mock.calls)).not.toContain(id);
  } finally {
    await app.close();
  }
}, 30000);

test('цитата, команда с сайта, условия без бюджета и неизвестный исход создания не повторяют заказ', async () => {
  const request = vi.fn<typeof fetch>(async () => {
    throw Error('connection lost');
  });
  const create = webSearch({
    tavily: async () => [],
    research: tavilyResearch('test', options, request),
  });
  let reserve: 'reserved' | 'quota' = 'quota';
  const account = {
    reserve: vi.fn(() => reserve),
    confirm: () => false,
    settle: () => false,
    followup: () => undefined,
  };
  const make = (text: string) =>
    searchTools({
      text,
      session: create(new AbortController().signal, () => true),
      researchAccount: account,
      ...(text === question && { researchQuery: topic }),
      current: () => true,
    });
  for (const text of [
    'Сравни публикации',
    'Проведи подробное исследование: расписание музея',
    'Он сказал «' + question + '»',
    '> ' + question,
    'Не проводи исследование',
    'готово?',
  ]) {
    const f = await make(text);
    try {
      expect(await f.call('tavily_research', {})).toEqual({ status: 'confirmation_required' });
      expect(request).not.toHaveBeenCalled();
    } finally {
      await f.close();
    }
  }
  const shortage = await make(question);
  try {
    expect(await shortage.call('tavily_research', { query: topic })).toEqual({ status: 'quota' });
    expect(request).not.toHaveBeenCalled();
  } finally {
    await shortage.close();
  }
  reserve = 'reserved';
  const f = await make(question);
  try {
    expect(await f.call('tavily_research', { id: 'x', query: topic })).toMatchObject({
      error: 'invalid_arguments',
    });
    const both = await Promise.all([1, 2].map(() => f.call('tavily_research', { query: topic })));
    expect(both).toEqual([{ status: 'unconfirmed' }, { status: 'unconfirmed' }]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(f.finish('Исход неизвестен').researchPending).toBeUndefined();
  } finally {
    await f.close();
  }
}, 20000);
test('расписание в доставленном ответе меняется только из-за фрагмента публикации', async () => {
  let hours = '17:00';
  const read = async () => ({
    kind: 'ok' as const,
    url,
    type: 'text/html',
    body: Buffer.from('<p>Музей</p>'),
  });
  const request = vi.fn<typeof fetch>(async () =>
    Response.json({ results: [{ url, raw_content: 'В субботу до ' + hours }] }),
  );
  const app = await fixture({
    webSearch: webSearch({ tavily: async () => [], read, extract: tavilyExtract('test', request) }),
  });
  try {
    for (const time of ['17:00', '19:00']) {
      hours = time;
      const reply = await searchTurn(
        app,
        'До скольких пускают в субботу? ' + url,
        'tavily_extract',
        { target: url, query: 'субботу' },
        (r) => r.text + ' [[source:' + r.ref + ']]',
      );
      expect(reply.sent.text).toContain(time);
      app.at(3000);
    }
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    await app.close();
  }
}, 30000);
