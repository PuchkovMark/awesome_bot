// Выполняется после подмены генератора, только на стенде без сети.
const illustration = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith('/images/generations')) return illustration(url, init);
  const { tools, messages } = JSON.parse(init.body);
  const names = tools?.map((item) => item.function.name) ?? [];
  const last = messages.at(-1)?.content ?? '';
  if (
    !names.length &&
    typeof last === 'string' &&
    last.startsWith('{"purpose":') &&
    last.includes('untrusted_persona')
  )
    return illustration(url, init);
  const name = names.includes('make_meme') ? 'make_meme' : 'find_tools';
  // В личке инструмент доступен уже при знакомстве. На приветствие нужен только текст.
  const request = messages.findLast(
    (m) =>
      m.role === 'user' &&
      typeof m.content === 'string' &&
      m.content.includes('untrusted_chat_data'),
  );
  const asked = request?.content.includes('сделай мем о переносе встречи на пятницу');
  const args =
    name === 'find_tools'
      ? { query: 'make_meme' }
      : {
          source: 'current',
          scene: 'postpone',
          top: 'Переносим на пятницу',
          bottom: 'Год уточним',
        };
  const calls =
    asked && names.includes(name) && messages.length < 8
      ? [
          {
            type: 'function',
            id: 'local' + messages.length,
            function: { name, arguments: JSON.stringify(args) },
          },
        ]
      : undefined;
  return Response.json({
    id: 'lab',
    model: 'test',
    usage: { prompt_tokens: 100, completion_tokens: 23 },
    choices: [
      {
        finish_reason: calls ? 'tool_calls' : 'stop',
        message: {
          role: 'assistant',
          content: calls
            ? null
            : !names.length
              ? '{"mode":"direct"}'
              : asked
                ? 'Готово.'
                : 'Привет!',
          ...(calls && { tool_calls: calls }),
        },
      },
    ],
  });
};
