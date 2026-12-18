import type { ActionCapability } from '../contracts/actions';
import { privateDelivery, type PersonalMedia } from './private-delivery';
import { privateControls } from './private-controls';
import { once } from 'node:events';
import { chmod, lstat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import type { Database } from 'better-sqlite3';
import { openCodexBridge, type CodexBridge } from '../app/codex-bridge';
import { ownerVkConsent } from '../app/owner-vk-consent';
import { openPrivateBridge } from '../app/private-bridge';
import { removeStaleSocket } from '../app/unix-socket';
import { VkApiError, type VkApi } from '../channels/vk/api';
import { vkCmid, vkRecord, type VkIncoming, isVkGroupChat } from '../channels/vk/normalize';
import { vkReplayWindowMs } from '../channels/vk/outbound';
import { penekPrefix, vkAnswerFits, vkMessageLength } from '../channels/vk/outbound-text';
import { ownerVersion, penekInput } from '../channels/vk/owner-recipient';
import { penekVkApi, vkPrivateMessages } from '../channels/vk/private-bridge';
import { VkRequestCancelled, waitForVkRead } from '../channels/vk/rate-limit';
import { parseOperatorRequest } from '../contracts/owner-operator';
import { requestListener } from '../http/request-listener';
import { privateBridgeDatabase, type PrivateBridgeStore } from '../storage/vk-private-bridge';

interface Binding {
  issue(): unknown;
  detach(): void;
  status(): unknown;
}

async function openBinding(path: string, operator: Binding, signal: AbortSignal) {
  const dir = await lstat(dirname(path));
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || dir.mode & 0o077)
    throw Error('gateway_operator_directory');
  await removeStaleSocket(path);
  const server = createServer(
    { maxHeaderSize: 2048, requestTimeout: 3000 },
    requestListener(async (req, res) => {
      let answer: unknown = { ok: false, error: 'forbidden' };
      res.setHeader('cache-control', 'no-store');
      res.setHeader('content-type', 'application/json');
      try {
        if (
          req.method === 'POST' &&
          req.url === '/v1/call' &&
          Number(req.headers['content-length']) <= 256
        ) {
          const chunks: Buffer[] = [];
          let bytes = 0;
          for await (const chunk of req) {
            bytes += chunk.length;
            if (bytes > 256) throw Error('oversize');
            chunks.push(chunk);
          }
          if (signal.aborted) throw Error('closed');
          const request = parseOperatorRequest(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          if (request?.operation === 'operator_link')
            answer = { ok: true, value: operator.issue() };
          if (
            request?.operation === 'operator_link_status' ||
            request?.operation === 'operator_unlink'
          ) {
            if (request.operation === 'operator_unlink') operator.detach();
            answer = { ok: true, value: operator.status() };
          }
        }
      } catch {
        answer = { ok: false, error: 'unavailable' };
      }
      res.end(JSON.stringify(answer));
    }),
  );
  server.maxConnections = 4;
  server.listen(path);
  await once(server, 'listening');
  function close() {
    server.close();
    server.closeAllConnections();
  }
  try {
    await chmod(path, 0o600);
  } catch (error) {
    close();
    throw error;
  }
  if (signal.aborted) close();
  else signal.addEventListener('abort', close, { once: true });
}

// Только уже разрешённая операция Пенька попадает в этот адаптер.
// Подписываем на границе VK, в журнале остаётся исходная реплика без подписи.
function botTransport(api: VkApi, store: PrivateBridgeStore, signal: AbortSignal): VkApi {
  const visible = penekVkApi(api, store, true);
  const { owner, peer, community } = store;
  return {
    ...visible,
    async request(method, args, guard) {
      if (method === 'messages.edit' && Number(args.peer_id) === peer) {
        const epoch = store.link()?.epoch;
        if (!epoch) return visible.request(method, args, guard);
        const cmid = vkCmid(args.cmid);
        if (!cmid || !guard?.requirePenekPrefix || owner.author(epoch, cmid)?.role !== 'bot')
          throw new VkRequestCancelled();
        const message = penekPrefix + args.message;
        if (!vkAnswerFits(message)) throw new VkRequestCancelled();
        return visible.request(
          method,
          { ...args, message },
          {
            ...guard,
            isCurrent: () => store.link()?.epoch === epoch && guard.isCurrent?.() !== false,
          },
        );
      }
      if (method !== 'messages.send' || Number(args.peer_ids) !== peer)
        return visible.request(method, args, guard);
      const epoch = store.link()?.epoch;
      const current = () =>
        !signal.aborted &&
        !guard?.signal?.aborted &&
        store.link()?.epoch === epoch &&
        guard?.isCurrent?.() !== false;
      if (!current()) throw new VkRequestCancelled();
      if (!epoch) return visible.request(method, args, { ...guard, isCurrent: current });
      const id = vkCmid(args.random_id);
      const message = args.message ? penekPrefix + args.message : penekPrefix.trim();
      if (!id || Buffer.byteLength(message) > vkMessageLength.value) throw new VkRequestCancelled();
      const fingerprint = owner.digest(
        epoch,
        JSON.stringify([message, args.attachment, args.forward, args.keyboard]),
      );
      const part = owner.reserve(epoch, 'bot:' + id, 0, { role: 'bot', fingerprint }, id);
      if (!part) throw new VkRequestCancelled();
      const stored = (cmid: number) => [{ peer_id: peer, conversation_message_id: cmid }];
      if (part.received) return stored(part.received);
      if (part.started_at) {
        const history = vkRecord(await visibleHistory(api, peer, guard));
        const rows = Array.isArray(history?.items)
          ? history.items.filter(
              (m) =>
                m?.peer_id === peer &&
                m.from_id === -community &&
                m.out === 1 &&
                m.random_id === id,
            )
          : [];
        const found =
          rows.length === 1 && rows[0].text === message && vkCmid(rows[0].conversation_message_id);
        if (found && current() && owner.confirm(epoch, id, found)) return stored(found);
        if (rows.length) throw new VkApiError(undefined);
      }
      const at = part.started_at || Date.now();
      const valid = () => current() && Date.now() >= at && Date.now() - at < vkReplayWindowMs;
      if (!valid()) throw new VkApiError(undefined);
      if (!part.started_at && !owner.start(epoch, id)) throw new VkRequestCancelled();
      const result = await api.request(
        method,
        { ...args, message },
        { ...guard, isCurrent: valid },
      );
      const line = Array.isArray(result) && result.length === 1 ? vkRecord(result[0]) : undefined;
      const cmid = line?.peer_id === peer && !line.error && vkCmid(line.conversation_message_id);
      if (cmid && (!current() || !owner.confirm(epoch, id, cmid))) throw new VkApiError(undefined);
      return result;
    },
  };
}

function visibleHistory(api: VkApi, peer: number, guard: Parameters<VkApi['request']>[2]) {
  return api.request('messages.getHistory', { peer_id: peer, count: 200 }, guard);
}

export async function openOwnerRouting(options: {
  db: Database;
  community: number;
  peer: number;
  api: VkApi;
  media?: typeof fetch;
  signal: AbortSignal;
  botReady: () => boolean;
  actions?: readonly ActionCapability[];
  personal?: readonly PersonalMedia[];
  bridgeSocket?: string;
  codexSocket?: string;
  operatorSocket?: string;
}) {
  const { db, community, peer, api } = options;
  if (
    !vkCmid(community) ||
    !vkCmid(peer) ||
    isVkGroupChat(peer) ||
    !db
      .prepare('SELECT 1 FROM gateway_stream WHERE id=1 AND community=? AND ready=1')
      .get(community) ||
    db.prepare('SELECT 1 FROM vk_private_links WHERE community<>? OR peer<>?').get(community, peer)
  )
    throw Error('gateway_identity');
  const store = privateBridgeDatabase(db, community, peer);
  const controller = new AbortController();
  const signal = AbortSignal.any([options.signal, controller.signal]);
  const messages = vkPrivateMessages(
    api,
    community,
    peer,
    options.media
      ? { documentFetch: options.media, photoFetch: options.media, voiceFetch: options.media }
      : {},
  );
  const controls = privateControls(db, store, api, options.actions ?? []);
  const tasks = new Set<Promise<void>>();
  let codex: CodexBridge | undefined;
  let bridge: Awaited<ReturnType<typeof openPrivateBridge>> | undefined;
  const ready = () => bridge?.ready() ?? false;
  const router = ownerVkConsent({
    store,
    messages,
    signal,
    botReady: options.botReady,
    openClawReady: ready,
    codex: () => codex,
    track(work) {
      tasks.add(work);
      void work.then(
        () => tasks.delete(work),
        () => tasks.delete(work),
      );
    },
  });
  const operator = {
    issue() {
      if (!ready() || signal.aborted) throw Error('bridge_unavailable');
      return store.issue();
    },
    detach() {
      if (!signal.aborted) store.detach();
    },
    status: () => ({ linked: !!store.link()?.epoch, ready: ready() }),
  };
  // Сбой одного канала не блокирует других получателей или сам Long Poll.
  if (options.bridgeSocket)
    bridge = await openPrivateBridge(
      options.bridgeSocket,
      store,
      messages,
      signal,
      undefined,
      router.openClawTimeout,
      true,
      { ...controls, ...privateDelivery(db, store, api, options.personal ?? [], options.media) },
    ).catch(() => undefined);
  if (options.codexSocket)
    codex = await openCodexBridge(options.codexSocket, {
      identity: { community, peer },
      linkedEpoch: () => (signal.aborted ? null : (store.link()?.epoch ?? null)),
      notify: router.notify,
    }).catch(() => undefined);
  if (options.operatorSocket)
    await openBinding(options.operatorSocket, operator, signal).catch(() => undefined);
  const botApi = botTransport(api, store, signal);
  return {
    store,
    botApi,
    button: controls.button,
    operator,
    resume: router.resume,
    botUnavailable: router.botUnavailable,
    async route(m: VkIncoming) {
      if (signal.aborted || (m.peerId === peer && m.authorId !== peer)) return;
      const routed = await router.route(m);
      if (!routed?.ownerRouted) return routed;
      const row = store.owner.get(routed.cmid);
      if (row?.step !== 'bot' || row.expires <= Date.now()) return;
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      const io = {
        signal: bounded,
        isCurrent: () =>
          !bounded.aborted && store.owner.current(row.epoch) && store.visible(row.cmid),
      };
      const original = await waitForVkRead(messages.read(row.cmid, io), bounded);
      if (
        !original ||
        !io.isCurrent() ||
        row.expires <= Date.now() ||
        store.owner.digest(row.epoch, ownerVersion(original)) !== row.version
      )
        return;
      return penekInput(original, row);
    },
    async close() {
      controller.abort();
      await codex?.close();
      await Promise.allSettled(tasks);
    },
  };
}
export type OwnerRouting = Awaited<ReturnType<typeof openOwnerRouting>>;
