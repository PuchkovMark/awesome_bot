import { expect, test, vi } from 'vitest';
import { newsEvidence, newsItems, newsWindow } from '../src/web-search/news';
import { webSearch } from '../src/web-search/search';
import { searchTools } from './helpers/search-tools';

const at = Date.parse('2026-12-14T21:01:00Z');
const zone = 'Europe/Moscow';
const story = {
  url: 'https://org.example/voronezh',
  title: 'Открытие',
  excerpt: 'Выставка',
  published: '2026-12-14T21:00:12Z',
  eventTime: '2026-10-01T10:20:00+03:00',
  newsLocation: 'Воронеж',
};
test('граница суток, скользящие сутки, пятница, местная дата и время события', () => {
  const today = newsWindow(at, zone, 'today');
  expect(today.from).toBe('2026-12-14T21:00:00Z');
  expect(newsWindow(at, zone, 'last_24h').from).toBe('2026-12-13T21:01:00Z');
  expect(newsWindow(at, zone, 'since_friday').from).toBe('2026-12-10T21:00:00Z');
  expect(newsWindow(at, 'UTC', 'today').from).toBe('2026-12-14T00:00:00Z');
  expect(newsEvidence(story, today)).toMatchObject({
    publication: 'in_period',
    event: 'earlier',
    location: 'Воронеж',
  });
  expect(newsEvidence({ ...story, published: 'час назад' }, today)).toMatchObject({
    publication: 'unknown',
  });
});
test('поздняя перепечатка, опровержение, изменение и другой город', () => {
  const other = { ...story, url: 'https://org.example/other', newsLocation: 'Другая область' };
  const correction = {
    ...story,
    url: 'https://org.example/denied',
    modified: '2026-12-14T21:00:39Z',
    excerpt: 'Опровержение. Открытие отменено.',
  };
  const update = {
    ...story,
    url: 'https://org.example/update',
    modified: '2026-12-14T21:00:30Z',
    excerpt: 'Открытие перенесено.',
  };
  const copy = { ...story, url: 'https://copy.example/', published: '2026-12-14T21:00:18Z' };
  expect(newsItems([copy, other, correction, update, story])).toEqual([
    story,
    other,
    update,
    correction,
  ]);
});
test('дата со страницы отдельно от события, порядок из публикации и проверка по старой ссылке', async () => {
  const read = vi.fn(async (url: string) => ({
    kind: 'ok' as const,
    url,
    type: 'text/html',
    body: Buffer.from(
      '<meta property="article:published_time" content="2026-12-14T21:00:03Z"><meta property="event:start_time" content="2026-12-10T08:00:00Z"><p>Обновление ' +
        url.split('/').at(-1) +
        '</p>',
    ),
  }));
  const search = vi.fn(async () => [
    story,
    { ...story, title: 'Концерт', url: 'https://org.example/show' },
  ]);
  const factory = webSearch({ serper: search, read });
  const context = {
    group: true,
    at,
    timezone: zone,
    current: () => true,
    text: 'Что нового за сегодня в Воронеже?',
  };
  const first = await searchTools({
    ...context,
    session: factory(new AbortController().signal, context.current),
  });
  try {
    expect(search).not.toHaveBeenCalled();
    const result = await first.call('web_search', {
      kind: 'news',
      query: 'Воронеж выставка',
      period: 'today',
    });
    expect(result).toMatchObject({ coverage: 'partial', window: { from: '2026-12-14T21:00:00Z' } });
    expect(result.results[0].dates).toMatchObject({
      publication: 'in_period',
      event: 'earlier',
      dateSource: 'page',
    });
    const [a, b] = result.results;
    const opening = 'Открытие [[source:' + a.ref + ']]';
    const concert = 'Концерт [[source:' + b.ref + ']]';
    const sparse = first.finish('1. Цветы\n2. ' + opening + '\n3) ' + concert);
    expect(sparse.selection).toMatchObject([
      { position: 2, name: 'Открытие' },
      { position: 3, name: 'Концерт' },
    ]);
    for (const ambiguous of [
      '1. ' + opening + '\n1. ' + concert,
      '1. ' + opening + '\n2. ' + opening,
      '2. ' + opening + ' и ' + concert,
      '2. Афиша\n' + opening,
    ])
      expect(first.finish(ambiguous).selection).toBeUndefined();
    const shown = first.finish(
      '1. Концерт [[source:' + b.ref + ']]\n2. Открытие [[source:' + a.ref + ']]',
    );
    expect(shown.selection?.map((it) => it.url)).toEqual(['https://org.example/show', story.url]);
    const next = await searchTools({
      ...context,
      text: 'А что со второй?',
      shown: () => ({ items: shown.selection!, ids: [7] }),
      session: factory(new AbortController().signal, context.current),
    });
    try {
      const item = await next.call('read_selection', { position: 2 });
      expect(item.items[0].title).toBe(story.title);
      expect(search).toHaveBeenCalledOnce();
      await next.call('open_web_page', { target: item.items[0].ref });
      expect(read.mock.lastCall?.[0]).toBe(story.url);
    } finally {
      await next.close();
    }
  } finally {
    await first.close();
  }
});
