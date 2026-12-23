import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

// Запуск из корня после npm run build. Доступ к внешней сети в этом опыте запрещён.
globalThis.fetch = async () => {
  throw Error('network disabled');
};
const moduleAt = (file) => pathToFileURL(resolve('dist', file));
const { webSearch } = await import(moduleAt('web-search/search.js'));
const { webTools } = await import(moduleAt('tools/web-search.js'));
const gate = moduleAt('app/product-conditions.js');
const check = existsSync(gate) && (await import(gate)).checkProductConditions;
const others = ['wildberries', 'yandex_market', 'avito'];
const cases = [
  ['Пенёк, поищи Galaxy A56 только на Ozon', 'ozon', ['ozon'], false, ['ozon']],
  ['Пенёк, поищи Galaxy A56 только на Ozon', 'wildberries', ['ozon'], false, []],
  ['Пенёк, посмотри Galaxy A56 везде кроме Ozon', 'wildberries', others, false, ['wildberries']],
  ['Пенёк, посмотри Galaxy A56 везде кроме Ozon', null, others, false, others],
  ['Пенёк, на Ozon я уже смотрел. Проверь остальные магазины', null, others, false, others],
  ['Пенёк, не хочу б/у, ищи Galaxy A56 только новый', 'avito', 'all', false, ['avito']],
  ['Пенёк, ищи Galaxy A56, б/у можно', 'avito', 'all', true, ['avito']],
  ['Пенёк, ищи Galaxy A56 в хорошем состоянии, можно с рук', 'avito', 'all', true, ['avito']],
  [
    'Пенёк, сравни Galaxy A56 на WB и Маркете',
    null,
    ['wildberries', 'yandex_market'],
    false,
    ['wildberries', 'yandex_market'],
  ],
  ['Пенёк, найди Galaxy A56', null, 'all', false, ['ozon', ...others]],
];
for (const [text, marketplace, markets, allowUsed, expected] of cases) {
  for (const name of ['product_search', 'web_search']) {
    const recipients = [];
    let checks = 0;
    const current = () => true;
    const signal = new AbortController().signal;
    const session = webSearch({
      market: async (q) => {
        recipients.push([q.marketplace, q.allowUsed === true]);
        return [];
      },
    })(signal, current);
    const checkProducts =
      check &&
      check({
        store: { begin: () => ({ kind: 'start' }), finish: () => true },
        text,
        sessionId: 'synthetic',
        signal,
        inputLimit: 8192,
        current,
        send: async (request) => {
          checks++;
          assert.equal(request.maxOutputTokens, 512);
          return {
            kind: 'complete',
            usage: { input: 417, output: 32 },
            text: JSON.stringify({
              mode: 'new',
              markets,
              used: allowUsed ? 'allow' : 'new',
              position: null,
            }),
          };
        },
      });
    const web = webTools({
      session,
      current,
      text,
      group: true,
      providerTools: true,
      checkProducts,
    });
    const tool = web.tools.find((t) => t.name === name);
    const args = {
      query: 'Galaxy A56',
      ...(marketplace && { marketplace }),
      ...(name === 'web_search'
        ? { kind: 'product' }
        : marketplace === 'avito'
          ? { allowUsed: true }
          : {}),
    };
    const started = performance.now();
    const { text: receipt } = await tool.execute(
      args,
      {},
      { name, id: 'check', arguments: JSON.stringify(args) },
    );
    const ms = Number((performance.now() - started).toFixed(3));
    if (check) {
      assert.deepEqual(
        recipients,
        expected.map((store) => [store, allowUsed]),
      );
      assert.equal(checks, 1);
    }
    console.log(
      JSON.stringify({
        text,
        name,
        marketplace,
        checks,
        recipients,
        status: JSON.parse(receipt).status,
        ms,
      }),
    );
  }
}
