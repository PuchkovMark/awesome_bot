/** Через stdin внутри тестового penek. Реальный каталог данных приложения и VK не изменяем. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const phase = process.argv[2];
assert.ok(['initial', 'independent', 'restarted', 'recovered'].includes(phase));
assert.equal(process.env.BOT_BACKUP_SCHEDULE, 'internal');
assert.equal(process.env.WEB_SEARCH_ENABLED, '1');
assert.ok(readFileSync('/run/secrets/settings', 'utf8').includes('TAVILY_API_KEY=FAKE_TAVILY_185'));
const fromImage = (path) => import(new URL(path, import.meta.url).href);
const { webSearch } = await fromImage('./dist/web-search/search.js');
const { openStorage } = await fromImage('./dist/storage/index.js');
const { lifecycleBackend } = await fromImage('./dist/storage/lifecycle-store.js');
const { searchResearchStore, recordResearchPending } = await fromImage(
  './dist/storage/search-research-store.js',
);

let allowed = true;
const attempts = [];
const url = 'https://museum.example/opening';
const session = webSearch({
  serper: async () => {
    attempts.push('serper');
    return 'quota';
  },
  tavily: async () => {
    attempts.push('tavily');
    return [{ url, title: 'Музей', excerpt: '' }];
  },
  read: async (link) => ({
    kind: 'ok',
    url: link,
    type: 'text/html',
    body: Buffer.from('<p>Открыт до 19:35.</p>'),
  }),
})(new AbortController().signal, () => allowed);
const query = { kind: 'facts', query: 'музей режим работы' };
const found = await session.search(query, 'serper');
assert.equal(found.status, 'ok');
assert.match(found.found[0].excerpt, /19:35/);
await session.search(query, 'serper');
allowed = false;
assert.equal((await session.search(query)).status, 'cancelled');
assert.deepEqual(attempts, ['serper', 'tavily']);

// На каждом этапе отказ соседей и перезапуск не должны менять адресата.
const { searxng } = await fromImage('./dist/web-search/marketplaces/searxng.js');
const markets = {
  ozon: ['ozon.ru', 'https://www.ozon.ru/product/item-3505990037/'],
  wildberries: ['wildberries.ru', 'https://www.wildberries.ru/catalog/366125524/detail.aspx'],
  yandex_market: ['market.yandex.ru', 'https://market.yandex.ru/card/model/4442314929'],
  avito: ['avito.ru', 'https://www.avito.ru/123456'],
};
for (const [marketplace, [domain, address]] of Object.entries(markets)) {
  const calls = [];
  const api = webSearch({
    market: searxng(async (endpoint, init) => {
      calls.push([String(endpoint), new URLSearchParams(init.body).get('q')]);
      return Response.json({
        results: [
          { url: address, title: 'Galaxy A56 8/256', content: 'Цена 1 ₽' },
          { url: 'https://wrong.example/123456', title: 'Другая площадка' },
        ],
        unresponsive_engines: [['bing', 'timeout']],
      });
    }),
    read: async (link) => {
      calls.push(link);
      const body =
        marketplace === 'avito'
          ? '<p>Модель: Galaxy A56</p><p>Состояние: новый</p><p>Статус: активно</p><p>Цена 24 000 ₽</p>'
          : '<p>Продавец: Магазин</p><p>Вариант: 8/256</p><p>В наличии</p><p>24 000 ₽</p>';
      return {
        kind: 'ok',
        url: link,
        type: 'text/html',
        body: Buffer.from('<h1>Galaxy A56 8/256</h1><p>Город: Москва</p>' + body),
      };
    },
  })(new AbortController().signal, () => true);
  const checked = await api.search({ kind: 'product', query: 'Galaxy A56', marketplace });
  assert.deepEqual(calls, [
    ['http://127.0.0.1:8888/search', 'site:' + domain + ' Galaxy A56'],
    address,
  ]);
  assert.equal(checked.found.length, 1, marketplace);
  assert.equal(checked.found[0].offer.url, address);
  // У Маркета нет SKU и идентификатора предложения. Сумма из выдачи недостоверна.
  assert.equal(checked.found[0].offer.price, marketplace === 'yandex_market' ? undefined : 24000);
}

// Подтверждение принадлежности периоду проверяем по собранному коду, отдельно от текста модели.
const { newsWindow, newsEvidence } = await fromImage('./dist/web-search/news.js');
const since = newsWindow(Date.UTC(2026, 11, 15, 21, 5), 'Europe/Moscow', 'today');
assert.equal(since.from, '2026-12-15T21:00:00Z');
const dates = newsEvidence(
  {
    title: 'Открытие',
    url,
    published: '2026-12-15T21:00:00Z',
    eventTime: '2026-12-15T20:59:59Z',
    dateSource: 'page',
  },
  since,
);
assert.equal(dates.publication, 'in_period');
assert.equal(dates.event, 'earlier');

const quota = {
  max: 110,
  bot: Number(process.env.TAVILY_RESEARCH_DAILY_CREDITS),
  chat: Number(process.env.TAVILY_RESEARCH_CHAT_CREDITS),
};
assert.deepEqual(quota, { max: 110, bot: 110, chat: 110 });
// Отдельный файл в одноразовом томе. Запуск стенда не меняет журнал рабочего бота.
const storage = await openStorage('/var/lib/penek/data/check-185.sqlite');
try {
  const lifecycle = lifecycleBackend(storage);
  const chat = 'vk:185';
  const scope =
    phase === 'initial'
      ? lifecycle.apply(lifecycle.begin(chat), { confidence: 'confirmed', bot: 'present' }).scope
      : lifecycle.current(chat);
  const append = async (messageId, role, replyToMessageId) =>
    (
      await storage.messages.append(scope, {
        chatId: chat,
        userId: role === 'user' ? chat : 'vk:42',
        timestamp: Date.now(),
        authorName: '',
        text: 'данные стенда',
        role,
        messageId,
        ...(replyToMessageId && { replyToMessageId }),
      })
    ).id;
  const lookup = (messageId) =>
    lifecycle.transaction(scope, (db) =>
      db
        .prepare('SELECT id FROM messages WHERE chat_id=? AND platform_message_id=?')
        .pluck()
        .get(chat, messageId),
    );
  const order = searchResearchStore(
    storage,
    scope,
    phase === 'initial' ? await append('1', 'user') : lookup('1'),
    chat,
  );
  if (phase === 'initial') {
    assert.equal(order.reserve(quota), 'reserved');
    assert.equal(order.confirm('research-probe-185'), true);
    await append('2', 'assistant', '1');
    lifecycle.transaction(scope, (db) => recordResearchPending(db, scope, '2', lookup('1')));
    await append('3', 'user', '2');
  }
  assert.equal(order.reserve(quota), 'duplicate');
  const status = searchResearchStore(storage, scope, lookup('3'), chat);
  if (phase !== 'recovered') assert.equal(status.reserve(quota), 'quota');
  const linked = status.followup('2');
  assert.equal(linked?.providerId, 'research-probe-185');
  if (phase === 'restarted' || phase === 'recovered') assert.equal(linked.settle(12), true);
  assert.equal(
    lifecycle.transaction(scope, (db) =>
      db.prepare('SELECT count(*) FROM search_research_charges').pluck().get(),
    ),
    1,
  );
  console.log(JSON.stringify({ phase, attempts, reservedOnce: true }));
} finally {
  await storage.close();
}
