// Загружается исключительно в тестовом Пеньке, контейнер изолирован от сети.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

globalThis.fetch = async (url, init) => {
  assert.equal(String(url), 'https://opencode.ai/inference/go/openai/v1/chat/completions');
  const { messages, tools } = JSON.parse(String(init.body));
  const data = JSON.parse(messages.at(-1).content);
  // Вступление персонажа не является ещё одним этапом работы.
  if (typeof data.purpose === 'string') {
    assert.ok(!tools?.length);
    return Response.json({
      id: 'lab',
      model: 'test',
      usage: { prompt_tokens: 100, completion_tokens: 12 },
      choices: [
        { finish_reason: 'stop', message: { role: 'assistant', content: 'Сверимся!\n{{data}}' } },
      ],
    });
  }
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
  // Данные и ответы вымышлены. Проверяем очередь, когда вызов исполнителя
  // ещё открыт, а выбор действия уже может вернуться.
  const controlled = data.taskData?.title === 'Пауза стенда';
  if (stage === 1 && existsSync('/tmp/check-document-outage')) {
    writeFileSync('/tmp/document-started', '1', { flag: 'wx' });
    for (let i = 0; i < 400 && !existsSync('/tmp/document-release'); i++) await wait(100);
    assert.ok(existsSync('/tmp/document-release'));
  }
  const block = '/tmp/author-work-started';
  const late = controlled && stage === 2 && !existsSync(block);
  if (late) {
    writeFileSync(block, 'wait', { flag: 'wx' });
    for (let i = 0; i < 400 && !existsSync('/tmp/author-work-release'); i++) await wait(100);
    assert.ok(existsSync('/tmp/author-work-release'));
  }
  const current = stage ? '' : data.current;
  const decision = current.includes('притормозим')
    ? { mode: 'control', action: 'pause' }
    : current.includes('Погнали')
      ? { mode: 'control', action: 'resume' }
      : current.includes('с задержкой')
        ? { mode: 'plan', plan: { ...plan, title: 'Пауза стенда' } }
        : { mode: 'plan', plan };
  const content = late
    ? 'Опоздавшая версия этапа.'
    : controlled
      ? 'Проверенный результат ' + stage + '.'
      : stage
        ? 'Раздел стенда ' + stage + ' проверен.'
        : JSON.stringify(decision);
  return Response.json({
    usage: { prompt_tokens: 100, completion_tokens: 28 },
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
  });
};
