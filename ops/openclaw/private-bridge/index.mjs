import { Buffer } from 'node:buffer';
import { request } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { mobileProcessor } from './mobile.mjs';
import { turnProcessor } from './turn.mjs';

const socketPath = process.env.BOT_PRIVATE_BRIDGE_SOCKET || '/run/awesome-bot-service/bridge.sock';
function connect(signal) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path: '/watch',
        headers: { 'x-bridge-version': '1', 'x-bridge-controls': '1' },
        signal,
        agent: false,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(Error('offline'));
          return;
        }
        res.once('error', () => {});
        res.once('data', (chunk) => resolve({ id: chunk.toString().trim(), stream: res }));
      },
    );
    const timeout = setTimeout(() => req.destroy(Error('watch_timeout')), 45000);
    req.once('response', (res) => {
      res.once('data', () => clearTimeout(timeout));
      res.once('close', () => reject(Error('offline')));
      res.once('error', reject);
    });
    req.once('close', () => clearTimeout(timeout));
    req.on('error', reject);
    req.end();
  });
}
function call(id, path, method, body, signal) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path,
        method,
        agent: false,
        headers: { 'x-bridge-version': '1', 'x-bridge': id },
        signal: globalThis.AbortSignal.any([signal, globalThis.AbortSignal.timeout(45000)]),
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', (c) => {
          size += c.length;
          if (size > 24 * 1024 * 1024) res.destroy(Error('size'));
          else chunks.push(c);
        });
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) throw Error('offline');
            resolve(JSON.parse(Buffer.concat(chunks).toString()));
          } catch (e) {
            reject(e);
          }
        });
      },
    );
    req.on('error', reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
export default {
  id: 'awesome-vk-private',
  name: 'Личка владельца VK',
  register(api) {
    if (process.env.AWESOME_VK_PRIVATE_BRIDGE !== '1') return;
    let stop, task;
    api.registerService({
      id: 'awesome-vk-private',
      start(ctx) {
        stop = new globalThis.AbortController();
        const signal = stop.signal;
        const turns = turnProcessor(
          process.env.OPENCLAW_STATE_DIR,
          ctx.workspaceDir ?? '/workspace',
          api.runtime.subagent,
        );
        const mobile = mobileProcessor(turns, signal);
        task = (async () => {
          try {
            while (!signal.aborted) {
              let stream, job;
              const connection = new globalThis.AbortController();
              const online = globalThis.AbortSignal.any([signal, connection.signal]);
              try {
                const health = await globalThis.fetch('http://127.0.0.1:18789/readyz', {
                  signal: globalThis.AbortSignal.any([
                    online,
                    globalThis.AbortSignal.timeout(2500),
                  ]),
                });
                if (!health.ok) throw Error('starting');
                const watch = await connect(online);
                stream = watch.stream;
                stream.once('close', () => connection.abort());
                while (!online.aborted) {
                  const packet = await call(watch.id, '/pulse', 'POST', undefined, online);
                  const { pending, check } = packet;
                  if (check && !job) {
                    const status = await globalThis.fetch('http://127.0.0.1:18789/readyz', {
                      signal: globalThis.AbortSignal.any([
                        online,
                        globalThis.AbortSignal.timeout(2500),
                      ]),
                    });
                    if (status.ok) await call(watch.id, '/ready', 'POST', undefined, online);
                  }
                  if (packet.controls === 1) {
                    mobile.tick(packet, (path, method, body) =>
                      call(watch.id, path, method, body, online),
                    );
                  } else if (pending && !job) {
                    job = (async () => {
                      const { item } = await call(watch.id, '/next', 'GET', undefined, online);
                      if (!item) return;
                      // Потеря соединения с VK-ботом не прерывает принятый модельный ход.
                      const reply = await turns.process(item, signal);
                      if (!online.aborted)
                        await call(
                          watch.id,
                          '/reply/' + item.epoch + '/' + item.cmid,
                          'POST',
                          reply,
                          online,
                        );
                    })()
                      .catch(() => {})
                      .finally(() => {
                        job = undefined;
                      });
                  }
                  await delay(650, undefined, { signal: online });
                }
              } catch {
                /* Сокет появляется снова после перезапуска единственного VK-бота. */
              } finally {
                connection.abort();
                stream?.destroy();
                await job;
              }
              if (!signal.aborted) await delay(500, undefined, { signal }).catch(() => {});
            }
          } finally {
            await mobile.close();
            turns.close();
          }
        })();
      },
      async stop() {
        stop?.abort();
        await task;
      },
    });
  },
};
