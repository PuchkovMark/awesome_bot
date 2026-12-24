// Предзагрузка внутри изолированного контейнера 243-mastra.sh. Внешний транспорт отсутствует.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
const log = (value) => appendFileSync('/run/recap-243.log', value + '\n');
function fail() {
  log('unexpected');
  throw Error('Неожиданный вызов в проверке 243');
}
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://opencode.ai/inference/go/openai/v1/chat/completions') fail();
  const { model, reasoning_effort: effort, tools = [], messages } = JSON.parse(init.body);
  if (model !== 'deepseek-v4.1-flash') fail();
  const tool_calls = [];
  let content = null;
  if (effort === 'max' && tools.some((t) => t.function.name === 'chat_recap')) {
    tool_calls.push({
      id: 'calendar',
      type: 'function',
      function: { name: 'chat_recap', arguments: '{}' },
    });
  } else if (effort === 'max' && !tools.length) {
    const { purpose, persona } = JSON.parse(messages.at(-1).content);
    if (persona?.kind !== 'untrusted_persona' || !purpose?.startsWith('Представь пересказ.')) fail();
    content = 'Вот что было.\n{{data}}';
  } else if (
    effort === 'low' &&
    messages[0].content.startsWith('Выбери режим по смыслу current.')
  ) {
    content = JSON.stringify({ mode: 'direct' });
  } else if (
    effort === 'low' &&
    !tools.length &&
    messages[0].content.startsWith('Разбери только собственную просьбу автора VK')
  ) {
    if (JSON.parse(messages.at(-1).content).request !== 'Что было вчера?') fail();
    log('command');
    content = JSON.stringify({ action: 'pass' });
  } else if (effort === 'low' && !tools.length) {
    const packet = JSON.parse(messages.at(-1).content);
    if (!Array.isArray(packet.rows) || packet.rows.length > 1) fail();
    const row = packet.rows[0];
    if (!row) content = JSON.stringify({ facts: [], changes: [] });
    else {
      const part = Number(/^Часть ([123])\./u.exec(row[3])?.[1]);
      if (!part) fail();
      log('part' + part);
      if (part === 3) {
        writeFileSync('/tmp/part243.pending', '1');
        while (!existsSync('/tmp/part243.release')) await delay(50);
        log('late');
      }
      const text =
        part === 3 ? 'ОТОЗВАНО243' : part === 2 ? 'Итог 243. Вторая часть.' : 'Первая часть.';
      content = JSON.stringify({
        facts: [[text, row[0]]],
        changes: [],
        memory: [{ row: row[0], quote: row[3].slice(0, 30), text, status: 'reported' }],
      });
    }
  } else fail();
  return Response.json({
    usage: { prompt_tokens: 12000, completion_tokens: 96 },
    choices: [
      {
        finish_reason: tool_calls.length ? 'tool_calls' : 'stop',
        message: { role: 'assistant', content, ...(tool_calls.length && { tool_calls }) },
      },
    ],
  });
};
