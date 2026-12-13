import { requestListener } from '../http/request-listener';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { PrivateBridgeStore } from '../storage/vk-private-bridge';
import {
  bridgeByteLimit,
  parseBridgeReply,
  type vkPrivateMessages,
} from '../channels/vk/private-bridge';
import { removeStaleSocket } from './unix-socket';

export async function openPrivateBridge(
  path: string,
  store: PrivateBridgeStore,
  messages: ReturnType<typeof vkPrivateMessages>,
  signal: AbortSignal,
) {
  let presence: { id: string; response: ServerResponse; pulse: number } | undefined;
  let publishing = false;
  const ready = () =>
    !!presence &&
    !signal.aborted &&
    !presence.response.destroyed &&
    Date.now() - presence.pulse < 4000;
  const server = createServer(
    { maxHeaderSize: 2048, requestTimeout: 20_000 },
    requestListener(async (req, res) => {
      res.setHeader('cache-control', 'no-store');
      function send(status: number, data: unknown) {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      }
      try {
        if (req.method === 'GET' && req.url === '/watch') {
          if (ready()) {
            send(409, {});
            return;
          }
          presence?.response.destroy();
          const live = { id: randomUUID(), response: res, pulse: Date.now() };
          presence = live;
          res.on('close', () => {
            if (presence === live) presence = undefined;
          });
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.write(live.id + '\n');
          return;
        }
        if (!ready() || req.headers['x-bridge'] !== presence?.id) {
          send(403, {});
          return;
        }
        if (req.method === 'POST' && req.url === '/pulse') {
          presence!.pulse = Date.now();
          send(200, { pending: !!store.next() });
          return;
        }
        const row = store.next();
        if (!row) {
          send(200, { item: null });
          return;
        }
        const watcher = presence;
        const isCurrent = () =>
          presence === watcher &&
          ready() &&
          store.link()?.epoch === row.epoch &&
          store.next()?.cmid === row.cmid;
        const guard = { signal, isCurrent };
        if (req.method === 'GET' && req.url === '/next') {
          const item = await messages.input(row, store, guard);
          send(200, { item: isCurrent() ? { epoch: row.epoch, cmid: row.cmid, ...item } : null });
          return;
        }
        if (req.method !== 'POST' || req.url !== '/reply/' + row.epoch + '/' + row.cmid) {
          send(409, {});
          return;
        }
        if (publishing) {
          send(409, {});
          return;
        }
        publishing = true;
        try {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const part of req) {
            size += part.length;
            if (size > bridgeByteLimit * 1.4 + 100000) {
              send(413, {});
              return;
            }
            chunks.push(part);
          }
          const reply = parseBridgeReply(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          if (!reply) {
            send(400, {});
            return;
          }
          if (!isCurrent() || !(await messages.publish(row, reply, store, guard))) {
            send(409, {});
            return;
          }
          store.finish(row.cmid, row.epoch);
          send(200, { delivered: true });
        } finally {
          publishing = false;
        }
      } catch {
        if (!res.headersSent) send(503, {});
        else res.destroy();
      }
    }),
  );
  server.maxConnections = 12;
  await removeStaleSocket(path);
  const started = once(server, 'listening');
  server.listen(path);
  await started;
  await chmod(path, 0o660);
  function stop() {
    presence?.response.destroy();
    presence = undefined;
    server.close();
    server.closeAllConnections();
  }
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
  return { ready };
}
