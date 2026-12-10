import { createServer } from 'node:http';

const model = 'fixture-model';

function toolCall(name, args) {
  return {
    role: 'assistant',
    content: null,
    tool_calls: [
      { id: 'call_' + name, type: 'function', function: { name, arguments: JSON.stringify(args) } },
    ],
  };
}

function respond(messages) {
  const userIndex = messages.findLastIndex(
    (m) =>
      m.role === 'user' &&
      /Запиши результаты четырёх утилит|Какая метка была/.test(JSON.stringify(m.content)),
  );
  const question = JSON.stringify(messages[userIndex]?.content ?? '');
  const marker = question.match(/H115-[a-f0-9]{16}/)?.[0];
  const replies = messages.slice(userIndex + 1);
  const calls = replies.flatMap((m) => m.tool_calls ?? []).map((call) => call.function.name);
  if (marker) {
    if (!calls.includes('exec')) {
      return toolCall('exec', {
        command: `(git --version && python --version && psql --version && jq --version && echo ${marker}) > /workspace/probe.txt`,
      });
    }
    if (!calls.includes('read')) return toolCall('read', { path: '/workspace/probe.txt' });
    const file = JSON.stringify(replies.filter((m) => m.role === 'tool' || m.role === 'user'));
    const ok = ['git version', 'Python 3', 'psql (PostgreSQL)', 'jq-', marker].every((part) =>
      file.includes(part),
    );
    return {
      role: 'assistant',
      content: ok ? 'Файл проверен. ' + marker : 'Не удалось прочитать результат четырёх команд.',
    };
  }
  const previous = JSON.stringify(messages.slice(0, userIndex)).match(/H115-[a-f0-9]{16}/)?.[0];
  return {
    role: 'assistant',
    content: previous ? 'Метка из предыдущего сообщения ' + previous : 'Метки в истории нет.',
  };
}

createServer(async (request, response) => {
  if (request.method === 'GET' && request.url.endsWith('/models')) {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    return response.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model' }] }));
  }
  if (request.method !== 'POST' || !request.url.endsWith('/chat/completions')) {
    response.writeHead(404);
    return response.end();
  }
  let raw = '';
  for await (const part of request) raw += part;
  const body = JSON.parse(raw);
  const message = respond(body.messages);
  const usage = { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140 };
  const base = { id: 'chatcmpl-fixture', created: Math.floor(Date.now() / 1000), model };
  const reason = message.tool_calls ? 'tool_calls' : 'stop';
  if (!body.stream) {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    return response.end(
      JSON.stringify({
        ...base,
        object: 'chat.completion',
        choices: [{ index: 0, message, finish_reason: reason }],
        usage,
      }),
    );
  }
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const delta = { ...message };
  if (message.tool_calls)
    delta.tool_calls = message.tool_calls.map((t, index) => ({ index, ...t }));
  for (const choice of [
    { index: 0, delta, finish_reason: null },
    { index: 0, delta: {}, finish_reason: reason },
  ]) {
    response.write(
      'data: ' +
        JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [choice], usage }) +
        '\n\n',
    );
  }
  response.end('data: [DONE]\n\n');
}).listen(8080, '0.0.0.0');
