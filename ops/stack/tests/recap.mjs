// Работает только в изолированном Compose-проекте из recap.sh.
import { appendFileSync } from 'node:fs';
const log = (event) => appendFileSync('/tmp/check-recap', event + '\n');
const fail = () => {
  log('unexpected');
  throw Error('Неверный вызов пересказа на стенде');
};
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://opencode.ai/inference/go/openai/v1/chat/completions') fail();
  const { model, messages, tools = [], reasoning_effort: effort } = JSON.parse(init.body);
  const calls = [];
  let content = null;
  if (model === 'deepseek-v4.1-flash' && effort === 'low' && !tools.length &&
      messages[0]?.role === 'system' && messages[0].content.startsWith('Выбери режим по смыслу current.')) {
    log('routing');
    content = JSON.stringify({ mode: 'direct' });
  } else if (model === 'deepseek-v4.1-flash' && tools.some((t) => t.function.name === 'chat_recap')) {
    log('period');
    calls.push({
      id: 'calendar',
      type: 'function',
      function: { name: 'chat_recap', arguments: '{}' },
    });
  } else if (model === 'deepseek-v4.1-flash' && effort === 'low') {
    const { rows } = JSON.parse(messages.at(-1).content);
    if (rows.length !== 1 || rows[0][3] !== 'Перенесли встречу в зал Б.') fail();
    log('summary');
    content = JSON.stringify({ text: 'Проверка 201. Выбрали зал Б.', facts: [['Зал Б', 1]] });
  } else fail();
  return Response.json({
    usage: { prompt_tokens: 128, completion_tokens: 35 },
    choices: [
      {
        finish_reason: calls.length ? 'tool_calls' : 'stop',
        message: { role: 'assistant', content, ...(calls.length && { tool_calls: calls }) },
      },
    ],
  });
};
