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
