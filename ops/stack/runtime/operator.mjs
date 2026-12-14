// Запрос поступает от оператора через stdin docker compose exec.
// Внешних сетевых портов нет. Сокет другого сервиса не смонтирован.
import { request } from 'node:http';
import { readFileSync } from 'node:fs';

const action = process.argv[2];
const health = action === 'health';
const socketPath =
  action === 'gateway' ? process.env.VK_GATEWAY_OPERATOR_SOCKET : process.env.BOT_OPERATOR_SOCKET;
const fail = () => {
  process.exitCode = 1;
};
try {
  if (!socketPath) throw Error();
  const message = health ? '{"operation":"status"}' : readFileSync(0, 'utf8');
  const req = request(
    {
      socketPath,
      path: '/v1/call',
      method: 'POST',
      agent: false,
      signal: AbortSignal.timeout(4800),
      headers: { 'Content-Type': 'application/json' },
    },
    (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (part) => {
        text += part;
        if (text.length > 2 ** 20) req.destroy(Error());
      });
      res.on('error', fail);
      res.on('end', () => {
        try {
          const result = JSON.parse(text);
          if (res.statusCode !== 200) throw Error();
          if (health) {
            if (!result.ok || result.value.state !== 'running') fail();
          } else process.stdout.write(JSON.stringify(result));
        } catch {
          fail();
        }
      });
    },
  );
  req.on('error', fail);
  req.end(message);
} catch {
  fail();
}
