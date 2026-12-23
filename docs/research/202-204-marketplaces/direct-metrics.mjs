// Запуск только вручную. Три открытых файла WB, токенизатор работает локально.
import { loadDeepSeekCounter, deepSeekModel } from '../../../dist/llm/deepseek-input.js';
import { publicResources } from '../../../dist/web-search/public-resource.js';
import { productLink, productUrl } from '../../../dist/web-search/products.js';
import { wbDetails } from '../../../dist/web-search/marketplaces/wildberries.js';
if (process.argv[2] !== '--public')
  throw new Error('Укажите --public для чтения трёх общедоступных файлов WB.');
const counter = (await loadDeepSeekCounter(deepSeekModel))();
const count = (text) =>
  counter({
    system: 'Сверь факты о товаре.',
    messages: [{ role: 'user', text }],
    sessionId: 'synthetic',
    maxOutputTokens: 4096,
  }).text;
const read = publicResources();
for (const id of ['366125524', '8655491', '604361542']) {
  let full;
  let requests = 0;
  const start = performance.now();
  const offer = await wbDetails(
    productLink(productUrl('wildberries', id)),
    async (url, options) => {
      requests++;
      const result = await read(url, options);
      if (result.kind === 'ok') full = result.body.toString('utf8');
      return result;
    },
    AbortSignal.timeout(5000),
  );
  const ms = Math.round(performance.now() - start);
  if (!offer || !full) {
    console.log({ id, requests, ms, status: 'unavailable' });
    continue;
  }
  console.log(
    JSON.stringify({
      id,
      requests,
      ms,
      full: count(full),
      short: count(JSON.stringify(offer)),
      fields: offer.facts.filter((x) => /Цвет|Модель|памяти|ISBN|страниц/u.test(x)),
    }),
  );
}
