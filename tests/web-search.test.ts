import { searchTools } from './helpers/search-tools';
import { permit } from './helpers/product-check';
import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { serper } from '../src/web-search/serper';
import { tavily, tavilyExtract } from '../src/web-search/tavily';
import type { ProviderResult, SearchQuery } from '../src/web-search/types';

const candidate = { url: 'https://museum.example/schedule', title: 'Музей', excerpt: '' };
const query = { kind: 'facts', query: 'расписание музея' } as const;
const signal = new AbortController().signal;

test('именованный поставщик может быть первым, параллельный повтор и сравнение используют одну попытку на поставщика', async () => {
  const { api, serper, tavily } = session([candidate]);
  const [a, b] = await Promise.all([api.search(query, 'tavily'), api.search(query, 'tavily')]);
  expect(a.round).toBe(b.round);
  expect(a.status).toBe('ok');
  expect(tavily).toHaveBeenCalledTimes(1);
  expect(serper).not.toHaveBeenCalled();
  await api.search(query, 'serper');
  await api.reserve(a.round!);
  expect(serper).toHaveBeenCalledTimes(1);
  expect(tavily).toHaveBeenCalledTimes(1);
});

test('новости, места и углублённый Tavily используют параметры и возвращают подтверждаемые сведения', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        places: [{ title: 'Музей', address: 'Казань, Кремль', placeId: 'synthetic' }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ news: [{ title: 'Открытие', link: candidate.url, date: '12 декабря' }] }),
    )
    .mockResolvedValueOnce(
      Response.json({
        answer: 'Сверьте расписание',
        results: [
          {
            url: candidate.url,
            title: 'Музей',
            content: 'Большая выдержка',
            published_date: '2026-12-12',
          },
        ],
      }),
    );
  expect(await serper('test', request)({ ...query, kind: 'places' }, signal)).toMatchObject([
    { address: 'Казань, Кремль', url: expect.stringContaining('query_place_id=synthetic') },
  ]);
  expect(
    await serper('test', request)(
      { ...query, kind: 'news', country: 'fr', language: 'fr' },
      signal,
    ),
  ).toMatchObject([{ published: '12 декабря' }]);
  expect(
    await tavily('test', request)(
      { ...query, kind: 'news', depth: 'advanced', includeAnswer: true },
      signal,
    ),
  ).toMatchObject([{ providerAnswer: 'Сверьте расписание', published: '2026-12-12' }]);
  expect(request.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
    '/places',
    '/news',
    '/search',
  ]);
  expect(JSON.parse(String(request.mock.calls[1]![1]!.body))).toMatchObject({ gl: 'fr', hl: 'fr' });
  expect(JSON.parse(String(request.mock.calls[2]![1]!.body))).toMatchObject({
    topic: 'news',
    search_depth: 'advanced',
    include_answer: true,
  });
});

function session(primary: ProviderResult) {
  const serper = vi.fn(async () => primary);
  const tavily = vi.fn(async () => [candidate]);
  const api = webSearch({
    serper,
    tavily,
    read: async (url) => ({
      kind: 'ok',
      url,
      type: 'text/html',
      body: Buffer.from('<p>Музей открывается в 11:00.</p>'),
    }),
  })(signal, () => true);
  return { api, serper, tavily };
}

test.each<ProviderResult>(['quota', 'unavailable', []])(
  'резерв для исхода %j вызывается один раз',
  async (primary) => {
    const { api, serper, tavily } = session(primary);
    const { found, round } = await api.search(query);
    expect(found[0]?.excerpt).toContain('11:00');
    expect(serper).toHaveBeenCalledTimes(1);
    expect(tavily).toHaveBeenCalledTimes(1);
    expect(await api.reserve(round!)).toEqual([]);
    expect(tavily).toHaveBeenCalledTimes(1);
  },
);

test('полезная выдача Serper оставляет резерв для уточнения, приватные ссылки не отправляются', async () => {
  const { api, serper, tavily } = session([candidate]);
  expect(await api.search({ ...query, query: 'https://vk.com/private' })).toEqual({
    searchIssue: 'private_data',
    found: [],
    round: undefined,
    status: 'denied',
  });
  expect(serper).not.toHaveBeenCalled();
  const { found, round } = await api.search(query);
  expect(found).toHaveLength(1);
  expect(tavily).not.toHaveBeenCalled();
  await api.reserve(round!);
  await api.reserve(round!);
  expect(tavily).toHaveBeenCalledTimes(1);
});

test('оба веб-адаптера отклоняют подбор товаров до передачи запроса', async () => {
  const request = vi.fn<typeof fetch>();
  const q: SearchQuery = {
    kind: 'product',
    query: 'квадратные часы с зелёным ремешком',
    marketplace: 'ozon',
  };
  for (const provider of [serper('synthetic-serper', request), tavily('synthetic-tavily', request)])
    expect(await provider(q, signal)).toBe('unavailable');
  expect(request).not.toHaveBeenCalled();
});

test.each([
  ['video', 'video/mp4'],
  ['audio', 'audio/mpeg'],
  ['pdf', 'application/pdf'],
] as const)('проверяет реальный вид материала %s перед выдачей ссылки', async (kind, type) => {
  const requested = { ...candidate, url: 'https://museum.example/' + kind };
  const primary = vi.fn(async () => [candidate]);
  const backup = vi.fn(async () => [requested]);
  const api = webSearch({
    serper: primary,
    tavily: backup,
    read: async (url) => ({
      kind: 'ok',
      url,
      type: url === requested.url ? type : 'text/html',
      body: Buffer.from('<p>Анонс без самого материала</p>'),
    }),
  })(signal, () => true);

  const result = await api.search({ kind, query: 'лекция о Сатурне' });
  expect(primary).toHaveBeenCalledTimes(1);
  expect(backup).toHaveBeenCalledTimes(1);
  expect(result.found.map((item) => item.url)).toEqual([requested.url]);
});

test('при отказе двух поставщиков итог отмечен как недоступный без повторных вызовов', async () => {
  const primary = vi.fn(async () => 'unavailable' as const);
  const backup = vi.fn(async () => 'quota' as const);
  const api = webSearch({ serper: primary, tavily: backup })(signal, () => true);
  const result = await api.search(query);
  expect(result).toMatchObject({
    found: [],
    status: 'unavailable',
    round: { reserveUsed: true, attempts: { serper: 'unavailable', tavily: 'quota' } },
  });
  expect(await api.reserve(result.round!)).toEqual([]);
  expect(primary).toHaveBeenCalledTimes(1);
  expect(backup).toHaveBeenCalledTimes(1);
});

test('поисковики сохраняют адрес файла и подпись даже без страницы', async () => {
  const file = 'https://gallery.example/planet.png';
  const response = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ images: [{ imageUrl: file, title: 'Венера' }] }))
    .mockResolvedValueOnce(
      Response.json({
        results: [{ url: candidate.url, images: [{ url: file, description: 'Снимок Венеры' }] }],
        images: [file, { url: file + '?2', description: 'Второй снимок' }],
      }),
    );
  const request = { kind: 'image', query: 'Венера' } as const;
  expect(await serper('test', response)(request, signal)).toMatchObject([
    { url: file, imageUrl: file, title: 'Венера' },
  ]);
  expect(await tavily('test', response)(request, signal)).toMatchObject([
    { url: candidate.url, imageUrl: file, title: 'Снимок Венеры' },
    { url: file, imageUrl: file },
    { url: file + '?2', imageUrl: file + '?2', title: 'Второй снимок' },
  ]);
});

test.each([0, 'selection_unavailable', 'cancelled'] as const)(
  'визуальный выбор с исходом %s правильно обрабатывает резерв',
  async (choice) => {
    const { readFile } = await import('node:fs/promises');
    const body = await readFile(new URL('./fixtures/web-image-search/venus.jpg', import.meta.url));
    const url = 'https://gallery.example/1';
    const row = { url, imageUrl: url, title: 'Обзор', excerpt: '' };
    const backup = vi.fn(async () => [{ ...row, title: 'Венера' }]);
    const api = webSearch({
      serper: async () => [row],
      tavily: backup,
      read: async () => ({ kind: 'ok', url, type: 'image/jpeg', body }),
    })(
      signal,
      () => true,
      async () => choice,
    );
    const result = await api.search({ kind: 'image', query: 'Венера' });
    expect(result.status).toBe(choice === 0 ? 'ok' : choice);
    expect(backup).toHaveBeenCalledTimes(choice === 0 ? 1 : 0);
  },
);

test('визуальный выбор отклоняет номер вне обзора и отменённое сравнение', async () => {
  const { webImageChoice } = await import('../src/app/web-image-choice');
  const { readFile } = await import('node:fs/promises');
  const bytes = await readFile(new URL('./fixtures/web-image-search/venus.jpg', import.meta.url));
  const url = 'https://gallery.example/one';
  const image = {
    url,
    imageUrl: url,
    title: 'Снимок',
    excerpt: '',
    width: 420,
    height: 420,
    photo: {
      kind: 'found' as const,
      source: url,
      mediaType: 'image/jpeg' as const,
      base64: bytes.toString('base64'),
    },
  };
  const invoke = vi.fn(async () => ({
    kind: 'complete' as const,
    text: '2',
    usage: { input: 10, output: 1 },
  }));
  const choose = webImageChoice('test-session', 16000, 1024, invoke);
  expect(await choose('Венера', [image], signal)).toBe('selection_unavailable');
  expect(await choose('Венера', [image], AbortSignal.abort())).toBe('cancelled');
  expect(invoke).toHaveBeenCalledOnce();
});

test('разные снимки одной статьи попадают в обзор один раз, подпись одного кандидата не скрывает остальные', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = 'https://journal.example/planets';
  const first = 'https://images.example/1',
    second = 'https://images.example/2';
  const images = await Promise.all(
    ['mars', 'venus'].map((name) =>
      readFile(new URL('./fixtures/web-image-search/' + name + '.jpg', import.meta.url)),
    ),
  );
  const row = { url: source, title: 'Венера', excerpt: '', imageUrl: first };
  const choose = vi.fn(async () => 2);
  const api = webSearch({
    serper: async () => [row, row, { ...row, title: 'Кадр', imageUrl: second }],
    tavily: vi.fn(),
    read: async (url) =>
      url === source
        ? {
            kind: 'ok',
            url,
            type: 'text/html',
            body: Buffer.from('<meta property="og:image" content="/cover">'),
          }
        : { kind: 'ok', url, type: 'image/jpeg', body: images[url === first ? 0 : 1]! },
  })(signal, () => true, choose);
  expect(await api.search({ kind: 'image', query: 'Венера' })).toMatchObject({
    status: 'ok',
    found: [{ imageUrl: second, url: source }],
  });
  expect(choose).toHaveBeenCalledWith(
    'Венера',
    [expect.objectContaining({ imageUrl: first }), expect.objectContaining({ imageUrl: second })],
    expect.any(AbortSignal),
  );
});

test('источник только со страницей даёт встроенное фото, а остановка чтения страницы сохраняет уже загруженный файл', async () => {
  const { readFile } = await import('node:fs/promises');
  const { findPublicImage } = await import('../src/web-search/image');
  const body = await readFile(new URL('./fixtures/web-image-search/venus.jpg', import.meta.url));
  const page = 'https://gallery.example/page',
    file = 'https://gallery.example/venus';
  const row = { url: page, title: 'Венера', excerpt: '' };
  const fromPage = await findPublicImage(
    async (url) =>
      url === page
        ? {
            kind: 'ok',
            url,
            type: 'text/html',
            body: Buffer.from('<article><img src="/venus"></article>'),
          }
        : { kind: 'ok', url, type: 'image/jpeg', body },
    row,
    signal,
  );
  expect(fromPage).toMatchObject({ url: page, imageUrl: file });
  const timer = new AbortController();
  const ready = await findPublicImage(
    async (url) => {
      if (url === file) return { kind: 'ok', url, type: 'image/jpeg', body };
      timer.abort();
      return { kind: 'limit' };
    },
    { ...row, imageUrl: file },
    timer.signal,
    () => true,
  );
  expect(ready).toMatchObject({ url: file, imageUrl: file });
});

test.each([true, false])('площадки не подменяют друг друга, группа %s', async (group) => {
  const stores = {
    ozon: 'https://ozon.ru/product/12345/',
    wildberries: 'https://www.wildberries.ru/catalog/12345/detail.aspx',
  };
  const search = vi.fn(async (q: SearchQuery) => [
    {
      url: q.marketplace === 'ozon' ? stores.ozon : stores.wildberries,
      title: 'Часы',
      excerpt: '',
    },
  ]);
  const tools = await searchTools({
    session: webSearch({
      market: search,
      read: async (url) => ({
        kind: 'ok',
        url,
        type: 'text/html',
        body: Buffer.from('<p>Часы 2 000 ₽</p>'),
      }),
    })(signal, () => true),
    text: 'Сравни цены на Ozon и Wildberries',
    checkProducts: permit(['ozon', 'wildberries']),
    group,
    providerTools: group,
    current: () => true,
  });
  try {
    for (const marketplace of ['ozon', 'wildberries', 'ozon'] as const) {
      const result = await tools.call('web_search', {
        kind: 'product',
        query: 'часы',
        marketplace,
      });
      expect(result.status).toBe('ok');
      expect(tools.finish('[[material:' + result.results[0].ref + ']]').sources).toEqual([
        stores[marketplace],
      ]);
    }
    expect(search).toHaveBeenCalledTimes(2);
  } finally {
    await tools.close();
  }
});

test('один раунд и две попытки без текста запроса, 25-я страница проверяет перенаправление', async () => {
  const events: import('../src/contracts/media-activity').MediaActivity[] = [];
  const read = vi.fn(
    async (
      url: string,
      args: Parameters<
        ReturnType<typeof import('../src/web-search/public-resource').publicResources>
      >[1],
    ) => {
      if (!args.redirect?.(new URL(url))) return { kind: 'limit' as const };
      return {
        kind: 'ok' as const,
        url,
        type: 'text/html',
        body: Buffer.from('<p>Расписание</p>'),
      };
    },
  );
  const api = webSearch({ serper: async () => 'quota', tavily: async () => [candidate], read })(
    signal,
    () => true,
    undefined,
    (event) => events.push(event),
  );
  await api.search(query);
  await api.search(query);
  expect(events.filter((e) => e.operation === 'search')).toHaveLength(1);
  expect(
    events
      .filter((e) => e.operation === 'serper' || e.operation === 'tavily')
      .map((e) => e.outcome),
  ).toEqual(['quota', 'ok']);
  expect(JSON.stringify(events)).not.toContain('музея');
  for (let i = 1; i <= 25; i++)
    expect(await api.open(candidate.url + '/' + i)).toMatchObject({ kind: 'ok' });
  expect(read).toHaveBeenCalledTimes(26);
  expect(events.filter((e) => e.operation === 'page' && e.outcome === 'started')).toHaveLength(26);
  expect(api.stopped()).toBeUndefined();
  await api.open(candidate.url + '/25', 'Расписание');
  expect(read).toHaveBeenCalledTimes(26);
});

test('Extract читает только разрешённую статью и не запрашивает одну страницу дважды', async () => {
  const url = candidate.url;
  for (const hours of ['15:00', '18:00']) {
    const request = vi.fn<typeof fetch>(async () =>
      Response.json({
        results: [{ url, raw_content: 'В субботу до ' + hours }],
        failed_results: [],
      }),
    );
    const api = webSearch({
      serper: async () => [candidate],
      extract: tavilyExtract('test', request),
      read: async (address) => ({
        kind: 'ok',
        type: 'text/html',
        url: address,
        body: Buffer.from(
          address.endsWith('/password') ? '<input type="password">' : '<p>Музей</p>',
        ),
      }),
    })(signal, () => true);
    const tools = await searchTools({
      session: api,
      text: 'До скольких открыт музей в субботу? ' + url,
      current: () => true,
    });
    try {
      const results = await tools.call('web_search', { kind: 'facts', query: 'музей' });
      const ref = results.results[0].ref;
      expect(
        (await tools.call('tavily_extract', { target: ref, query: 'субботу' })).text,
      ).toContain(hours);
      expect((await tools.call('tavily_extract', { target: url })).text).toContain(hours);
      expect(
        (await tools.call('tavily_extract', { target: 'https://other.example/page' })).status,
      ).toBe('denied');
      for (const page of [
        url + '?secret=1',
        url + '/password',
        'https://vk.com/doc1',
        'http://127.0.0.1/',
      ])
        expect((await api.extract!(page, '')).kind).toBe('denied');
      expect(request).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body)).urls).toEqual([url]);
    } finally {
      await tools.close();
    }
  }
});
test('частичный отказ и подмена URL у Extract не создают источник', async () => {
  for (const bad of [
    {
      failed_results: [{ url: candidate.url }],
      results: [{ url: candidate.url, raw_content: 'неверно' }],
    },
    { results: [{ url: 'https://another.example', raw_content: 'неверно' }] },
  ]) {
    const client = tavilyExtract('test', async () => Response.json(bad));
    expect((await client(candidate.url, signal)).kind).toBe('unavailable');
  }
});

test('поиск отклоняет ключи, закрытые ссылки и попытку чтения после отзыва', async () => {
  const search = vi.fn(async () => [candidate]);
  let live = true;
  const api = webSearch({ serper: search })(signal, () => live);
  for (const query of ['token=private', 'tvly-synthetic-key', 'vk.ru/doc1']) {
    expect((await api.search({ query, kind: 'facts' })).status).toBe('denied');
  }
  live = false;
  expect((await api.search(query)).status).toBe('cancelled');
  expect(search).not.toHaveBeenCalled();
});
test('приветствие и обсуждение журнала не запускают поиск и не прячут доступную схему', async () => {
  let initial: string[] | undefined;
  const search = vi.fn(async () => [candidate]);
  for (const text of [
    'Привет!',
    'Пенёк, что мы решили вчера?',
    'О чём говорили в чате?',
    'Кто писал про Озон?',
    'Сколько сейчас времени?',
    'Найди в журнале новость про выставку',
  ]) {
    const f = await searchTools({
      text,
      current: () => true,
      session: webSearch({ serper: search })(signal, () => true),
    });
    try {
      const names = f.issued.map((item) => item.name);
      initial ??= names;
      expect(names).toEqual(initial);
      expect(names).toContain('web_search');
      expect(names).not.toContain('tavily_search');
      expect((await f.call('tavily_search', query)).error).toBe('tool_denied');
    } finally {
      await f.close();
    }
  }
  expect(search).not.toHaveBeenCalled();
});
test('разные параметры глубины не сливаются, а слово «сравни» не переключает поставщика в личке', async () => {
  const client = vi.fn(async () => [candidate]);
  for (const group of [true, false]) {
    const first = vi.fn(async () => [candidate]);
    const f = await searchTools({
      text: 'Сравни источники',
      current: () => true,
      providerTools: group,
      session: webSearch({
        serper: first,
        tavily: client,
        read: async (url) => ({
          kind: 'ok',
          url,
          type: 'text/html',
          body: Buffer.from('<p>Факт</p>'),
        }),
      })(signal, () => true),
    });
    try {
      client.mockClear();
      if (group) {
        await f.call('tavily_search', query);
        await f.call('tavily_search', { ...query, depth: 'advanced' });
        expect(client).toHaveBeenCalledTimes(2);
      } else {
        await f.call('web_search', query);
        expect(first).toHaveBeenCalledTimes(1);
        expect(client).not.toHaveBeenCalled();
      }
    } finally {
      await f.close();
    }
  }
});

test('повторное чтение по выданному ref не скачивает страницу и недоступно другому запросу', async () => {
  const read = vi.fn(async (url: string) => ({
    kind: 'ok' as const,
    url,
    type: 'text/html',
    body: Buffer.from('<p>Начало статьи</p><p>Вторая строка</p><p>Дальше</p><p>Касса до семи.</p>'),
  }));
  const start = webSearch({ serper: async () => [candidate], read });
  let active = true;
  const current = () => active;
  const a = await searchTools({ session: start(signal, current), text: 'Музей', current });
  const b = await searchTools({ session: start(signal, current), text: 'Музей', current });
  try {
    const result = await a.call('web_search', { kind: 'facts', query: 'музей' });
    const target = result.results[0].ref;
    expect(result.results[0].excerpt).not.toContain('семи');
    expect((await a.call('open_web_page', { target, query: 'Касса' })).text).toContain('семи');
    expect((await b.call('open_web_page', { target })).status).toBe('denied');
    active = false;
    expect((await a.call('open_web_page', { target })).error).toBe('tool_denied');
    expect(read).toHaveBeenCalledOnce();
  } finally {
    await a.close();
    await b.close();
  }
});

test('модель может дочитать указанное ею место за первым окном длинного абзаца', async () => {
  const read = vi.fn(async (url: string) => ({
    kind: 'ok' as const,
    url,
    type: 'text/html',
    body: Buffer.from(
      '<p>История музея. ' + 'Экспозиция. '.repeat(110) + 'Касса по субботам до 17:30.</p>',
    ),
  }));
  const start = webSearch({
    serper: async () => [{ ...candidate, published: '2026-12-09' }],
    read,
  });
  const current = () => true;
  const tools = await searchTools({ session: start(signal, current), text: 'Музей', current });
  try {
    const {
      results: [card],
    } = await tools.call('web_search', { kind: 'facts', query: 'история музея' });
    expect(card.excerpt).not.toContain('17:30');
    const page = await tools.call('open_web_page', {
      target: card.ref,
      query: 'касса по субботам',
    });
    expect(page.text).toContain('17:30');
    expect(card.truncated).toBe(true);
    expect(page).toMatchObject({ ref: card.ref, truncated: true, published: '2026-12-09' });
    expect(read).toHaveBeenCalledOnce();
  } finally {
    await tools.close();
  }
});

test.each([false, true])(
  'седьмой отдельный поиск и повтор старого запроса в том же сеансе, группа %s',
  async (group) => {
    const search = vi.fn(async (input: SearchQuery) => [
      { ...candidate, url: candidate.url + '/' + input.query.at(-1) },
    ]);
    const read = vi.fn(async (url: string) => ({
      kind: 'ok' as const,
      url,
      type: 'text/html',
      body: Buffer.from('<p>Выставка ' + url.at(-1) + '</p>'),
    }));
    const api = webSearch({ serper: search, read })(signal, () => true);
    const tools = await searchTools({
      session: api,
      text: 'Сравни расписания',
      group,
      providerTools: group,
      current: () => true,
    });
    try {
      for (const i of [1, 2, 3, 4, 5, 6, 7, 1]) {
        const result = await tools.call('web_search', {
          kind: 'facts',
          query: 'расписание выставки ' + i,
        });
        expect(result.status).toBe('ok');
        expect(result.results[0].excerpt).toContain('Выставка ' + i);
      }
      expect(search).toHaveBeenCalledTimes(7);
      expect(read).toHaveBeenCalledTimes(7);
    } finally {
      await tools.close();
    }
  },
);

test('28 секунд делятся между чтениями страниц, ожидание поиска и модели не учитывается', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  try {
    const search = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 35_000);
      });
      return [candidate];
    });
    const read = vi.fn(async (url: string) => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 4000);
      });
      return { kind: 'ok' as const, url, type: 'text/html', body: Buffer.from('<p>Сеансы</p>') };
    });
    const api = webSearch({ serper: search, read })(signal, () => true);
    for (let i = 1; i <= 6; i++) {
      const pending = api.search({ ...query, query: 'экспозиция ' + i });
      await vi.advanceTimersByTimeAsync(39_000);
      expect((await pending).status).toBe('ok');
      await vi.advanceTimersByTimeAsync(65_000);
      expect(api.stopped()).toBeUndefined();
    }
    const last = api.search({ ...query, query: 'экспозиция 7' });
    await vi.advanceTimersByTimeAsync(38_999);
    expect(api.stopped()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect((await last).status).toBe('limit');
    expect(api.stopped()).toBe('limit');
    expect((await api.search({ ...query, query: 'выставка' })).status).toBe('limit');
    expect(search).toHaveBeenCalledTimes(7);
    expect(read).toHaveBeenCalledTimes(7);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test('параллельные чтения делят время. Зависший Extract прерывается по общему остатку', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  try {
    const read = vi.fn(async (url: string) => {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 1000);
      });
      return { kind: 'ok' as const, url, type: 'text/html', body: Buffer.from('<p>Сеансы</p>') };
    });
    const extract = vi.fn(
      async (_url: string, _request: AbortSignal) => new Promise<never>(() => {}),
    );
    const api = webSearch({ read, extract })(signal, () => true);
    const pair = Promise.all([api.open(candidate.url), api.open(candidate.url + '/two')]);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await pair).map((result) => result.kind)).toEqual(['ok', 'ok']);
    await vi.advanceTimersByTimeAsync(40_000);
    const stalled = api.extract!(candidate.url, '');
    await vi.advanceTimersByTimeAsync(1000);
    const request = extract.mock.calls[0]![1];
    await vi.advanceTimersByTimeAsync(25_999);
    expect(request.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(request.aborted).toBe(true);
    expect((await stalled).kind).toBe('limit');
    expect((await api.open(candidate.url + '/other')).kind).toBe('limit');
    expect(read).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

test('после 24 страниц работают проверка товара, Extract и один разрешённый заказ исследования', async () => {
  let current = true;
  const product = 'https://ozon.ru/product/12345/';
  const read = vi.fn(async (url: string) => ({
    kind: 'ok' as const,
    url,
    type: 'text/html',
    body: Buffer.from(
      url === product
        ? '<h1>Часы</h1><p>Продавец: Магазин</p><p>Вариант: стандарт</p><p>Город: Москва</p><p>2 000 ₽</p>'
        : '<p>Расписание</p>',
    ),
  }));
  const extract = vi.fn(async () => ({ kind: 'ok' as const, text: 'Вход с 11:00.' }));
  const order = vi.fn(async () => ({
    status: 'pending' as const,
    id: 'ticket',
    sources: [],
    report: '',
  }));
  const api = webSearch({
    market: async () => [{ ...candidate, url: product }],
    serper: async (input) => [{ ...candidate, url: candidate.url + '/' + input.query.at(-1) }],
    read,
    extract,
    research: { limits: { bot: 500, chat: 150 }, call: order },
  })(signal, () => current);
  for (let i = 1; i <= 7; i++)
    expect((await api.search({ ...query, query: 'музей ' + i })).status).toBe('ok');
  for (let i = 1; i <= 17; i++) await api.open(candidate.url + '/day/' + i);
  expect(read).toHaveBeenCalledTimes(24);
  const goods = await api.search({ kind: 'product', query: 'часы', marketplace: 'ozon' });
  expect(goods.status).toBe('ok');
  expect(goods.found[0]?.offer?.price).toBe(2000);
  expect(await api.extract!(candidate.url, 'вход')).toMatchObject({
    kind: 'ok',
    text: 'Вход с 11:00.',
  });
  expect((await api.extract!(candidate.url, '')).kind).toBe('ok');
  expect(extract).toHaveBeenCalledOnce();
  expect(api.research!.available()).toBe(true);
  expect(await api.research!.call({ query: 'История музея' })).toMatchObject({ status: 'pending' });
  expect(api.research!.available()).toBe(false);
  expect(await api.research!.call({ query: 'Ещё один заказ' })).toBe('unavailable');
  expect(await api.research!.call({ id: 'ticket' })).toMatchObject({ status: 'pending' });
  expect(order).toHaveBeenCalledTimes(2);
  current = false;
  expect((await api.search(query)).status).toBe('cancelled');
  expect((await api.extract!(candidate.url, '')).kind).toBe('cancelled');
  expect((await api.open(candidate.url + '/day/1')).kind).toBe('denied');
  expect(await api.productPage(product)).toBeUndefined();
  expect(await api.research!.call({ id: 'ticket' })).toBe('unavailable');
  expect(order).toHaveBeenCalledTimes(2);
  expect(read).toHaveBeenCalledTimes(26);
});

test('бюджет поставщика и неизвестный исход не разрешают повторную оплату и обход через резерв', async () => {
  const save = vi.fn(() => true);
  const authorize = vi.fn((_provider: string, _key: string) => save as typeof save | undefined);
  const primary = vi.fn(async (): Promise<ProviderResult> => {
    throw Error('Сеть недоступна.');
  });
  const backup = vi.fn(async () => []);
  const api = webSearch({ serper: primary, tavily: backup })(
    signal,
    () => true,
    undefined,
    undefined,
    undefined,
    authorize,
  );
  for (let i = 0; i < 2; i++) expect((await api.search(query)).status).toBe('partial');
  expect(primary).toHaveBeenCalledOnce();
  expect(backup).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledExactlyOnceWith(1);
  authorize.mockReturnValue(undefined);
  for (let i = 0; i < 2; i++)
    expect((await api.search({ ...query, query: 'другая экспозиция' })).status).toBe('limit');
  expect(authorize).toHaveBeenCalledTimes(3);
  expect(primary).toHaveBeenCalledOnce();
  expect(backup).toHaveBeenCalledOnce();
});

test.each([true, false])(
  'выдержку с годом можно дополнить датой по полю без нового запроса, группа %s',
  async (group) => {
    const read = vi.fn(async (url: string) => ({
      kind: 'ok' as const,
      url,
      type: 'text/html',
      body: Buffer.from(
        '<h1>Кино Спутник 2026</h1><p>Описание картины</p>' +
          '<p>Длинный текст.</p>'.repeat(120) +
          '<p>Премьера</p><p>18 декабря (Мир)</p><p>Расписание в городе не опубликовано.</p>',
      ),
    }));
    const source = vi.fn(async () => [
      { url: 'https://cinema.example/film', title: 'Кино Спутник 2026', excerpt: '2026' },
    ]);
    const session = webSearch({ serper: source, read })(signal, () => true);
    const tools = await searchTools({
      session,
      current: () => true,
      text: 'Когда премьера фильма Спутник?',
      group,
      providerTools: group,
    });
    try {
      const result = await tools.call('web_search', { kind: 'facts', query: 'кино Спутник 2026' });
      const card = result.results[0];
      expect(card.truncated).toBe(true);
      expect(card.excerpt).not.toContain('18 декабря');
      expect(tools.instruction()).toContain('open_web_page');
      const detail = await tools.call('open_web_page', { target: card.ref, query: 'Премьера' });
      expect(detail.text).toContain('18 декабря (Мир)');
      expect(detail.text).toContain('Расписание в городе не опубликовано');
      expect(detail.text.length).toBeLessThan(820);
      expect(source).toHaveBeenCalledOnce();
      expect(read).toHaveBeenCalledOnce();
      expect(tools.finish('В мире 18 декабря [[source:' + card.ref + ']].').text).toBe(
        'В мире 18 декабря.',
      );
    } finally {
      await tools.close();
    }
  },
);
