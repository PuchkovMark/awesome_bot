// Только для изолированного стенда. Имитатор не знает точного текста команды и не вызывает инструменты.
import assert from 'node:assert/strict';
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), 'https://opencode.ai/inference/go/openai/v1/chat/completions');
  const { messages, tools } = JSON.parse(String(init.body));
  assert.ok(!tools?.length);
  const input = JSON.parse(messages.at(-1).content);
  assert.equal(typeof input.purpose, 'string');
  return Response.json({
    id: 'lab',
    model: 'test',
    usage: { prompt_tokens: 100, completion_tokens: 12 },
    choices: [
      { finish_reason: 'stop', message: { role: 'assistant', content: 'Сверимся!\n{{data}}' } },
    ],
  });
};
