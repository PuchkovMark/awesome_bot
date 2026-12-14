// Фиктивная модель видит только запросы из своего сетевого пространства.
// Контрольное слово доступно только после успешного вызова инструмента read.
import http from 'node:http';
http
  .createServer(async (req, res) => {
    let b = '';
    for await (const c of req) b += c;
    try {
      const data = JSON.parse(b),
        tool = data.tools?.some((t) => t.function?.name === 'read');
      const match = JSON.stringify(data.messages?.filter((m) => m.role === 'tool')).match(
        /брусника-179-[a-f0-9]{10}/u,
      );
      if (match) console.log('actual_read');
      if (!match && !tool) throw Error('read tool unavailable');
      const info = {
        id: 'chatcmpl-179',
        created: Math.floor(Date.now() / 1000),
        model: data.model,
      };
      const msg = {
        role: 'assistant',
        ...(match
          ? { content: match[0] }
          : {
              content: null,
              tool_calls: [
                {
                  ...(data.stream ? { index: 0 } : {}),
                  id: 'call_read179',
                  type: 'function',
                  function: {
                    name: 'read',
                    arguments: JSON.stringify({ path: '/workspace/check-115.txt' }),
                  },
                },
              ],
            }),
      };
      const finish_reason = match ? 'stop' : 'tool_calls';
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
