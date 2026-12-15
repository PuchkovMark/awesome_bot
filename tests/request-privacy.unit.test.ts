import { test, expect, vi } from 'vitest';
import { requestPrivacy } from '../src/web-search/request-privacy';
import { webSearch } from '../src/web-search/search';

test('формулировки из реплики, анкеты, файла и пути запрещены до передачи', () => {
  const guard = requestPrivacy();
  guard.observe(
    JSON.stringify({
      current: { text: 'Пенёк, проверь театр Орион в Туле' },
      history: [{ author: 'Матвей', text: 'Мы заедем за бабушкой в пятницу' }],
      profile: { facts: ['Каштановая'] },
    }),
  );
  guard.observe(JSON.stringify({ parts: [{ text: 'Договор Лоцман' }] }), true);
  expect(guard.allows('театр Орион Тула 15 ноября')).toBe(true);
  for (const q of [
    'Матвей',
    'Мы заедем за бабушкой',
    'каштановая',
    'Лоцман',
    'u12',
    'vk:9',
    'id42',
  ])
    expect(guard.allows(q), q).toBe(false);
  expect(guard.url('https://museum.example/' + encodeURIComponent('Лоцман'))).toBe(false);
  expect(guard.url('https://museum.example/a?access_token=test')).toBe(false);
  expect(guard.url('https://vk.com/im?sel=42')).toBe(false);
});
test('проверка перед каждым запросом, даже в резерве и при отозванном разрешении', async () => {
  const privacy = requestPrivacy();
  const serper = vi.fn(async () => {
    privacy.observe('Камертон', true);
    return 'quota' as const;
  });
  const tavily = vi.fn(async () => []);
  const read = vi.fn(async () => ({ kind: 'unavailable' as const }));
  let current = true;
  const api = webSearch({ serper, tavily, read })(
    new AbortController().signal,
    () => current,
    undefined,
    undefined,
    privacy,
  );
  await api.search({ kind: 'facts', query: 'Камертон' });
  expect(serper).toHaveBeenCalledOnce();
  expect(tavily).not.toHaveBeenCalled();
  expect((await api.search({ kind: 'product', city: 'Камертон', query: 'книга' })).status).toBe(
    'denied',
  );
  await api.open('https://museum.example/' + encodeURIComponent('Камертон'));
  current = false;
  await api.open('https://museum.example/allowed');
  expect(read).not.toHaveBeenCalled();
});

test('короткая реплика, двухбуквенный автор и частные адреса блокируются до обоих сетевых портов', async () => {
  const guard = requestPrivacy();
  guard.observe(
    JSON.stringify({
      current: { text: 'Мой позывной Камертон' },
      history: [{ author: 'Ян', text: 'На выходных нас нет' }],
    }),
  );
  guard.observe(JSON.stringify({ current: { text: 'Мой запасной позывной теперь Альфа' } }));
  const serper = vi.fn(async () => []);
  const read = vi.fn(async () => ({ kind: 'unavailable' as const }));
  const session = webSearch({ serper, read })(
    new AbortController().signal,
    () => true,
    undefined,
    undefined,
    guard,
  );
  for (const query of [
    'Мой позывной Камертон',
    'Ян новости Воронежа',
    'Мой запасной позывной теперь Альфа',
  ]) {
    expect((await session.search({ kind: 'news', query })).status).toBe('denied');
  }
  for (const url of [
    'https://VK.com./im?sel=42',
    'https://static.userapi.com../doc',
    'https://example.test/path?sess%69on=41',
    'https://example.test/session/123',
    'https://example.test/Ян',
    'https://ян.example.test/article',
  ]) {
    await session.open(url);
  }
  expect(serper).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(guard.allows('Маяк новости Воронежа')).toBe(true);
});

test('защита добавленных слоёв не относит уже опубликованный материал к частным данным', () => {
  const guard = requestPrivacy();
  guard.observeEnrichment(
    JSON.stringify({
      evidence: [{ title: 'Афиша', text: 'Площади города Воронежа' }],
      participantCards: [{ nickname: 'Пеликан' }],
      chatPassport: { glossary: 'Камертон' },
      chatSummaries: [{ text: 'Туманность' }],
    }),
  );
  for (const token of ['Пеликан', 'Камертон', 'Туманность'])
    expect(guard.allows(token + ' сегодня')).toBe(false);
  expect(guard.allows('Афиша Воронежа')).toBe(true);
});

test('путь сеанса в выдаче не раскрывается, соседняя открытая статья доступна', async () => {
  const session = 'https://agenda.example/session/public-1';
  const article = 'https://agenda.example/events/talk';
  const serper = vi.fn(async () => [
    { url: session, title: 'Личный сеанс', excerpt: 'Непроверенные данные' },
    { url: article, title: 'Программа', excerpt: 'Доклад о городе' },
  ]);
  const read = vi.fn(async (url: string) => ({
    kind: 'ok' as const,
    url,
    type: 'text/html',
    body: Buffer.from('<p>Доклад о городе начнётся в 12 часов.</p>'),
  }));
  const api = webSearch({ serper, read })(
    new AbortController().signal,
    () => true,
    undefined,
    undefined,
    requestPrivacy(),
  );
  const result = await api.search({ kind: 'news', query: 'Доклад о городе' });
  expect(result.found.map((item) => item.url)).toEqual([article]);
  expect(result.found[0]?.excerpt).toContain('12 часов');
  expect(read.mock.calls.map(([url]) => url)).toEqual([article]);
  expect(JSON.stringify(result.found)).not.toContain('Непроверенные данные');
});
