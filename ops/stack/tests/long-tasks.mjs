// Загружается исключительно в тестовом Пеньке, контейнер изолирован от сети.
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';

globalThis.fetch = async (url, init) => {
  assert.equal(String(url), 'https://opencode.ai/inference/go/openai/v1/chat/completions');
  const { messages, tools } = JSON.parse(String(init.body));
  const data = JSON.parse(messages.at(-1).content);
  const stage = data.taskData?.currentStage ?? 0;
  assert.ok(Number.isInteger(stage) && stage >= 0 && stage <= 4);
  appendFileSync('/tmp/long-test', String(stage) + '\n');
  const plan = {
    title: 'Смета стенда',
    stages: ['Варианты', 'Проверка', 'Расчёт', 'Заключение'],
    ...(messages.at(-1).content.includes('Смета в TXT') && { format: 'txt' }),
  };
  if (!stage) {
    assert.ok(!tools?.length);
    assert.equal(typeof data.current, 'string');
  }
  const content = stage
    ? 'Раздел стенда ' + stage + ' проверен.'
    : JSON.stringify({ mode: 'plan', plan });
  return Response.json({
    usage: { prompt_tokens: 100, completion_tokens: 28 },
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
  });
};
