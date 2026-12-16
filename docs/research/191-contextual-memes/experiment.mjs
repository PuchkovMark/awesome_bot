// Изолированная проверка каталога. Не входит в сборку и не принимает текст от участников.
import assert from 'node:assert/strict';
const catalog = new Map([
  ['waiting', 'waiting-cat'],
  ['choice', 'two-buttons'],
  ['surprise', 'surprised-koala'],
  ['postpone', null],
]);
function params(name, key) {
  if (name === 'search_meme_templates' && catalog.has(key))
    return { name, arguments: { query: key, limit: 3 } };
  if (name === 'get_meme_template' && key && [...catalog.values()].includes(key))
    return { name, arguments: { slug: key } };
  throw Error('Недопустимый запрос');
}
assert.throws(() => params('create_meme', 'waiting'));
assert.throws(() => params('search_meme_templates', 'Переносим на пятницу. Год уточним'));
assert.throws(() => params('get_meme_template', 'vk:123456789'));
assert.throws(() => params('get_meme_template', 'https://example.com'));
async function read(name, key) {
  const body = params(name, key);
  const response = await fetch('https://memebo.at/mcp', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: body }),
  });
  assert(response.ok);
  const raw = await response.text();
  const event =
    raw
      .split('\n')
      .find((s) => s.startsWith('data: '))
      ?.slice(6) ?? raw;
  const content = JSON.parse(event).result;
  assert(!content.isError);
  return JSON.parse(content.content[0].text);
}
const results = [];
for (const [topic, slug] of catalog) {
  const start = performance.now();
  const report = { topic, search: params('search_meme_templates', topic), matched: false };
  try {
    const { templates, totalMatches } = await read('search_meme_templates', topic);
    report.count = totalMatches;
    if (slug && templates.some((t) => t.slug === slug)) {
      report.lookup = params('get_meme_template', slug);
      const detail = await read('get_meme_template', slug);
      const template = detail.template ?? detail;
      report.matched = template.slug === slug;
      report.slots = template.suggestedCaptionCount;
      report.hasMeaning = !!(template.meaning || detail.meaning);
    }
  } catch {
    report.unavailable = true;
  }
  report.ms = Math.round(performance.now() - start);
  results.push(report);
}
console.log(JSON.stringify(results, null, 2));
