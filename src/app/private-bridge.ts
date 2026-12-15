import { requestListener } from '../http/request-listener';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { signedParts } from '../channels/vk/outbound-text';
import type { PendingTurn, PrivateBridgeStore } from '../storage/vk-private-bridge';
import {
  bridgeByteLimit,
  parseBridgeReply,
  type BridgeReply,
  type vkPrivateMessages,
} from '../channels/vk/private-bridge';
import { removeStaleSocket } from './unix-socket';

const turnMs = 600_000;
const ioMs = 45_000;

// Чужой Promise может игнорировать сигнал. По истечении срока отзываем и право записи.
async function bounded<T>(
  parent: AbortSignal,
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
) {
  parent.throwIfAborted();
  const timer = new AbortController();
  const current = AbortSignal.any([timer.signal, parent]);
  const error = Promise.withResolvers<never>();
  const cancel = () => error.reject(Error('bridge_timeout'));
  current.addEventListener('abort', cancel, { once: true });
  const handle = setTimeout(() => timer.abort(), Math.max(1, ms));
  try {
    return await Promise.race([work(current), error.promise]);
  } finally {
    clearTimeout(handle);
    current.removeEventListener('abort', cancel);
    timer.abort();
  }
}

export interface OwnerControls {
  pulse(epoch: string): unknown;
  delivered(epoch: string): unknown;
  confirmedBy(row: PendingTurn, receipt: unknown): number | undefined;
  publish(
    row: PendingTurn,
    reply: BridgeReply,
    guard: { signal: AbortSignal; isCurrent(): boolean },
  ): Promise<{ messageId: number | null; files: number[] } | undefined>;
  reconcile(
    row: PendingTurn,
    count: number,
    guard: { signal: AbortSignal; isCurrent(): boolean },
  ): Promise<boolean | undefined>;
  update(
    row: PendingTurn,
    stage: string,
    guard: { signal: AbortSignal; isCurrent(): boolean },
  ): Promise<unknown>;
}

export async function openPrivateBridge(
  path: string,
  store: PrivateBridgeStore,
  messages: ReturnType<typeof vkPrivateMessages>,
  signal: AbortSignal,
  clock = () => performance.now(),
  onTimeout?: (row: PendingTurn) => boolean,
  versioned = false,
  controls?: OwnerControls,
) {
  let presence:
    { id: string; response: ServerResponse; pulse: number; controls: boolean } | undefined;
  const origin = Date.now() - clock();
  // Монотонная граница не даёт сдвигу часов назад продлить ход.
  const now = () => Math.max(Date.now(), Math.trunc(origin + clock()));
  const remaining = (row: PendingTurn) => row.accepted_at + turnMs - now();
  const connected = () =>
    !!presence &&
    !signal.aborted &&
    !presence.response.destroyed &&
    clock() - presence.pulse < 4000;
  const matches = (row: PendingTurn) => {
    const current = controls
      ? store.pending().find((entry) => entry.cmid === row.cmid)
      : store.next();
    return (
      current?.epoch === row.epoch &&
      current.cmid === row.cmid &&
      current.timed_out === row.timed_out
    );
  };
  // Уведомление о результате не зависит от живости Gateway. После начала
  // публикации допустима только сверка тех же частей.
  let notifying = false;
  async function settle(row: PendingTurn) {
    const left = Math.min(row.timed_out!, row.accepted_at + turnMs) + ioMs - now();
    if (left <= 0) {
      store.uncertain(row.cmid, row.epoch);
      return;
    }
    try {
      if (row.parts === null && row.route === 'harness' && onTimeout?.(row)) {
        store.finish(row.cmid, row.epoch);
        return;
      }
      if (
        await bounded(signal, left, async (active) => {
          const guard = { signal: active, isCurrent: () => !active.aborted && matches(row) };
          if (row.parts !== null) {
            const managed = await controls?.reconcile(row, row.parts, guard);
            return managed ?? messages.reconcile(row, row.parts, store, guard);
          }
          const text = row.issued
            ? 'Не удалось подтвердить результат. Повторно команду не запускал.'
            : 'Не удалось начать выполнение запроса в OpenClaw.';
          return messages.publish(row, { text, files: [] }, store, guard);
        })
      ) {
        store.finish(row.cmid, row.epoch);
        return;
      }
    } catch {
      /* Неизвестный исход доставки не разрешает ещё одну отправку. */
    }
    if (!signal.aborted && row.parts !== null && row.route === 'harness' && onTimeout?.(row))
      return;
    if (!signal.aborted) store.uncertain(row.cmid, row.epoch);
  }
  function inspect() {
    let row = store.next();
    if (row && row.timed_out === null && remaining(row) <= 0) {
      store.expire(row, row.accepted_at + turnMs);
      row = store.next();
    }
    if (row && row.timed_out !== null && !notifying) {
      notifying = true;
      settle(row)
        .catch(() => {})
        .finally(() => {
          notifying = false;
        });
    }
    return row;
  }
  const ready = () => {
    if (!connected()) return false;
    inspect();
    return !store.link()?.stalled;
  };
  let publishing = false;
  let reading = false;
  const server = createServer(
    { maxHeaderSize: 2048, requestTimeout: 20_000 },
    requestListener(async (req, res) => {
      res.setHeader('cache-control', 'no-store');
      function send(status: number, data: unknown) {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      }
      try {
        if (versioned && req.headers['x-bridge-version'] !== '1') {
          send(400, {});
          return;
        }
        if (req.method === 'GET' && req.url === '/watch') {
          if (connected()) {
            send(409, {});
            return;
          }
          presence?.response.destroy();
          const live = {
            id: randomUUID(),
            response: res,
            pulse: clock(),
            controls: !!controls && req.headers['x-bridge-controls'] === '1',
          };
          presence = live;
          res.on('close', () => {
            if (presence === live) presence = undefined;
          });
          res.writeHead(200, { 'content-type': 'text/plain' });
          res.write(live.id + '\n');
          return;
        }
        if (!connected() || req.headers['x-bridge'] !== presence?.id) {
          send(403, {});
          return;
        }
        const first = inspect();
        const extended = presence?.controls && controls;
        const specific =
          extended &&
          /^\/(?:next|reply|stage)\/([a-f0-9-]{36})\/([1-9]\d{0,14})(?:\/([a-z-]+))?$/u.exec(
            req.url ?? '',
          );
        const row = specific
          ? store
              .pending()
              .find((entry) => entry.epoch === specific[1] && entry.cmid === Number(specific[2]))
          : first;
        if (req.method === 'POST' && req.url === '/pulse') {
          presence!.pulse = clock();
          const link = store.link();
          send(200, {
            pending: row?.timed_out === null,
            check: !!link?.stalled,
            ...(extended && {
              controls: 1,
              binding: link?.epoch
                ? {
                    community: store.community,
                    peer: store.peer,
                    owner: store.peer,
                    epoch: link.epoch,
                  }
                : null,
              jobs: store
                .pending()
                .filter((entry) => entry.timed_out === null && remaining(entry) > 0)
                .map((entry) => ({
                  cmid: entry.cmid,
                  epoch: entry.epoch,
                  acceptedAt: entry.accepted_at,
                  remainingMs: remaining(entry),
                })),
              events: link?.epoch ? extended.pulse(link.epoch) : [],
              delivered: link?.epoch ? extended.delivered(link.epoch) : [],
            }),
          });
          return;
        }
        if (req.method === 'POST' && req.url === '/ready') {
          const epoch = store.link()?.epoch;
          if (epoch && (!row || row.timed_out === null)) store.checked(epoch);
          send(200, {});
          return;
        }
        if (!row || row.timed_out !== null) {
          send(200, { item: null });
          return;
        }
        const watcher = presence;
        const isCurrent = () =>
          presence === watcher && connected() && remaining(row) > 0 && matches(row);
        const guard = (active: AbortSignal) => ({
          signal: active,
          isCurrent: () => !active.aborted && isCurrent(),
        });
        if (
          extended &&
          specific &&
          req.method === 'POST' &&
          specific[3] &&
          req.url?.startsWith('/stage/') &&
          row.issued &&
          row.route === 'harness' &&
          isCurrent()
        ) {
          send(
            200,
            await bounded(signal, Math.min(ioMs, remaining(row)), (active) =>
              extended.update(row, specific[3]!, guard(active)),
            ),
          );
          return;
        }
        if (
          req.method === 'GET' &&
          (req.url === '/next' || (specific && req.url === '/next/' + row.epoch + '/' + row.cmid))
        ) {
          if (reading || publishing) {
            send(200, { item: null });
            return;
          }
          reading = true;
          try {
            const item = await bounded(signal, Math.min(ioMs, remaining(row)), async (active) =>
              messages.input(row, store, guard(active)),
            );
            send(200, {
              item:
                isCurrent() && !res.destroyed && store.issued(row)
                  ? {
                      epoch: row.epoch,
                      cmid: row.cmid,
                      acceptedAt: row.accepted_at,
                      remainingMs: remaining(row),
                      ...(extended && {
                        community: store.community,
                        peer: store.peer,
                        owner: store.peer,
                      }),
                      ...item,
                    }
                  : null,
            });
            return;
          } finally {
            reading = false;
          }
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
          await bounded(signal, Math.min(ioMs, remaining(row)), async (active) => {
            const cancel = () => req.destroy();
            active.addEventListener('abort', cancel, { once: true });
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
              const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              const reply = parseBridgeReply(body);
              if (!reply) {
                if (extended && guard(active).isCurrent()) {
                  const messageId = extended.confirmedBy(row, body);
                  if (messageId) {
                    store.finish(row.cmid, row.epoch);
                    send(200, { delivered: true, messageId, files: [] });
                    return;
                  }
                }
                send(400, {});
                return;
              }
              if (extended) {
                const result = await extended.publish(row, reply, guard(active));
                if (!result || !guard(active).isCurrent()) {
                  send(409, {});
                  return;
                }
                store.finish(row.cmid, row.epoch);
                send(200, { delivered: true, ...result });
                return;
              }
              if (
                !guard(active).isCurrent() ||
                !store.publishing(row, signedParts(reply.text, '[OpenClaw] ').length) ||
                !(await messages.publish(row, reply, store, guard(active))) ||
                !guard(active).isCurrent()
              ) {
                send(409, {});
                return;
              }
              store.finish(row.cmid, row.epoch);
              send(200, { delivered: true });
            } finally {
              active.removeEventListener('abort', cancel);
            }
          });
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
  try {
    await chmod(path, 0o660);
  } catch (error) {
    server.close();
    server.closeAllConnections();
    throw error;
  }
  const ticker = setInterval(() => {
    try {
      inspect();
    } catch {
      /* Хранилище может закрываться одновременно с сокетом. */
    }
  }, 500);
  ticker.unref();
  function stop() {
    clearInterval(ticker);
    presence?.response.destroy();
    presence = undefined;
    server.close();
    server.closeAllConnections();
  }
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
  return { ready };
}
