import { vi } from 'vitest';
import { ownerVkConsent } from '../../src/app/owner-vk-consent';
import { createVkApi } from '../../src/channels/vk/api';
import { parseVkIncoming, type VkIncoming } from '../../src/channels/vk/normalize';
import { vkPrivateMessages } from '../../src/channels/vk/private-bridge';
import { openStorage } from '../../src/storage/index';
import { privateBridgeStore, type PrivateBridgeStore } from '../../src/storage/vk-private-bridge';
import type { CodexBridge, CodexRequest, CodexResponse } from '../../src/contracts/codex-bridge';

export function directRoute(store: PrivateBridgeStore, ready: boolean, input: VkIncoming) {
  const controller = new AbortController();
  const router = ownerVkConsent({
    store,
    botReady: () => true,
    openClawReady: () => ready,
    codex: () => undefined,
    messages: vkPrivateMessages(
      createVkApi(store.community, async () => {
        throw Error('no_transport');
      }),
      store.community,
      store.peer,
    ),
    signal: controller.signal,
    track: () => controller.abort(),
  });
  const result = router.route(input);
  if (result instanceof Promise) throw Error('unexpected_async_route');
  return result;
}

export async function ownerFixture(path = ':memory:') {
  const storage = await openStorage(path);
  const store = privateBridgeStore(storage, 314, 73);
  let sequence = 0;
  type Message = {
    peer_id: number;
    from_id: number;
    text: string;
    date: number;
    conversation_message_id: number;
    attachments?: unknown[];
    reply_message?: unknown;
    fwd_messages?: unknown[];
    random_id?: number;
    out?: number;
  };
  const rows = new Map<number, Message>();
  const sent: Message[] = [];
  let lose = false;
  const request = vi.fn(async (method: string, args: Record<string, string | number>) => {
    if (method === 'messages.getByConversationMessageId')
      return {
        items: String(args.conversation_message_ids)
          .split(',')
          .flatMap((id) => rows.get(Number(id)) ?? []),
      };
    if (method === 'messages.getHistory') return { items: sent };
    if (method !== 'messages.send') throw Error(method);
    const copy: Message = {
      peer_id: Number(args.peer_ids),
      from_id: -314,
      out: 1,
      text: String(args.message),
      random_id: Number(args.random_id),
      date: 42,
      conversation_message_id: ++sequence,
    };
    rows.set(sequence, copy);
    sent.push(copy);
    if (lose) throw Error('lost_receipt');
    return [copy];
  });
  const api = createVkApi(314, request);
  const download = vi.fn(
    async (url: Parameters<typeof fetch>[0]) =>
      new Response('байты ' + String(url).split('/').at(-1)),
  );
  const messages = vkPrivateMessages(api, 314, 73, { documentFetch: download });
  const ready = { bot: true, harness: true, codex: true };
  const projects = ['Кабинет'];
  const submit = vi.fn(async (r: CodexRequest): Promise<CodexResponse> => ({
    kind: 'reply',
    thread: r.thread ?? 'new-' + r.cmid,
    title: 'Кабинет',
    text: 'Ответ по задаче ' + r.cmid,
  }));
  const codex: CodexBridge = {
    ready: () => ready.codex,
    projects: () => projects,
    submit,
    close: async () => {},
  };
  const controller = new AbortController();
  const active = new Set<Promise<void>>();
  const router = ownerVkConsent({
    store,
    messages,
    botReady: () => ready.bot,
    openClawReady: () => ready.harness,
    codex: () => codex,
    signal: controller.signal,
    track(work) {
      active.add(work);
      void work.then(
        () => active.delete(work),
        () => active.delete(work),
      );
    },
  });
  async function drain() {
    while (active.size) await Promise.all(active);
  }
  function incoming(text: string, reply?: Message, doc?: number, extra: Partial<Message> = {}) {
    const raw: Message = {
      peer_id: 73,
      from_id: 73,
      date: 42,
      text,
      conversation_message_id: ++sequence,
      ...(reply && { reply_message: reply }),
      ...(doc && {
        attachments: [
          {
            type: 'doc',
            doc: { owner_id: 73, id: doc, title: 'Личный файл.txt', url: 'https://vk.ru/' + doc },
          },
        ],
      }),
      ...extra,
    };
    rows.set(sequence, raw);
    const event = parseVkIncoming(
      { type: 'message_new', group_id: 314, object: { message: raw } },
      314,
    );
    if (event.kind !== 'message') throw Error('bad_fixture');
    return event.message;
  }
  if (!store.link()?.epoch) {
    const code = store.issue().code;
    await router.route(incoming(code));
    store.finish(sequence, store.link()!.epoch!);
  }
  const epoch = store.link()!.epoch!;
  const guard = {
    signal: controller.signal,
    isCurrent: () => !controller.signal.aborted && store.owner.current(epoch),
  };
  return {
    storage,
    store,
    epoch,
    api,
    messages,
    router,
    rows,
    ready,
    projects,
    submit,
    download,
    request,
    sent,
    guard,
    incoming,
    drain,
    loseReceipt() {
      lose = true;
    },
    async send(text: string, reply?: Message, doc?: number) {
      const m = incoming(text, reply, doc);
      const result = await router.route(m);
      await drain();
      return { m, result };
    },
    async close() {
      controller.abort();
      await drain();
      await storage.close();
    },
  };
}
