// Фиктивная модель видит только запросы из своего сетевого пространства.
// Контрольное слово доступно только после успешного вызова инструмента read.
import { existsSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

function invoke(data, name, id, args) {
  if (!data.tools?.some((t) => t.function?.name === name))
    throw Error('Недоступен инструмент ' + name);
  return {
    role: 'assistant',
    content: null,
    tool_calls: [
      {
        ...(data.stream ? { index: 0 } : {}),
        id,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  };
}
async function respond(data) {
  const turn = data.messages.findLastIndex(
    (m) => m.role === 'user' && /\[VK [0-9a-f-]{36}\/\d+\]/u.test(JSON.stringify(m.content)),
  );
  const last = turn >= 0 ? turn : data.messages.findLastIndex((m) => m.role === 'user');
  const input = JSON.stringify(data.messages[last]?.content ?? '');
  if (input.includes('проверка материалов 189')) {
    // Только фиксированная команда внутри одноразового OpenClaw. Из запроса
    // берётся лишь UUID задания из метки, поставленной мостом.
    const marker = /\[VK ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/150007\]/u.exec(input);
    if (!marker || !input.includes('Владелец выбрал формат: PPTX и PDF.'))
      throw Error('Не подтверждены задание и оба формата');
    const directory = '/workspace/.vk-private/' + marker[1] + '/150007';
    const calls = data.messages.slice(last + 1).filter((m) => m.role === 'tool');
    if (!calls.length)
      return invoke(data, 'exec', 'call_files189', {
        command:
          'cp -- /workspace/stand-189.pptx /workspace/stand-189.pdf ' +
          directory +
          '/ && echo delivered-to-workspace-189',
      });
    if (!JSON.stringify(calls).includes('delivered-to-workspace-189'))
      throw Error('Не подтверждена подготовка материалов');
    return {
      role: 'assistant',
      content: [
        'Подготовлены два материала 189.',
        'MEDIA: ' + directory + '/stand-189.pptx',
        'MEDIA: ' + directory + '/stand-189.pdf',
      ].join('\n'),
    };
  }
  const match = JSON.stringify(
    data.messages.slice(last + 1).filter((m) => m.role === 'tool'),
  ).match(/брусника-179-[a-f0-9]{10}/u);
  if (match) {
    console.log('actual_read');
    return { role: 'assistant', content: match[0] };
  }
  if (/\[VK [0-9a-f-]{36}\/150010\]/u.test(input)) {
    // Удерживаем только этот вызов внутри одноразового OpenClaw. Проверка
    // отпустит его после получения ответа на команду отмены через шлюз.
    writeFileSync('/tmp/run-189-started', '');
    const deadline = Date.now() + 45_000;
    while (!existsSync('/tmp/run-189-release')) {
      if (Date.now() > deadline) throw Error('Не получена квитанция о попытке остановки');
      await delay(100);
    }
  }
  return invoke(data, 'read', 'call_read179', { path: '/workspace/check-115.txt' });
}
http
  .createServer(async (req, res) => {
    let b = '';
    for await (const c of req) b += c;
    try {
      const data = JSON.parse(b);
      const info = {
        id: 'chatcmpl-179',
        created: Math.floor(Date.now() / 1000),
        model: data.model,
      };
      const msg = await respond(data);
      const finish_reason = msg.tool_calls ? 'tool_calls' : 'stop';
      if (data.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        for (const [delta, finish] of [
          [msg, null],
          [{}, finish_reason],
        ])
          res.write(
            'data: ' +
              JSON.stringify({
                ...info,
                object: 'chat.completion.chunk',
                choices: [{ index: 0, delta, finish_reason: finish }],
              }) +
              '\n\n',
          );
        res.end('data: [DONE]\n\n');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            ...info,
            object: 'chat.completion',
            choices: [{ index: 0, message: msg, finish_reason }],
          }),
        );
      }
    } catch (e) {
      console.error(e.message);
      res.writeHead(400);
      res.end('{}');
    }
  })
  .listen(18093, '127.0.0.1');
