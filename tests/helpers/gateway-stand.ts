import { expect, vi } from 'vitest';
import { join } from 'node:path';
import type { ActionCapability } from '../../src/contracts/actions';
import { gatewayClient, type BotSnapshot } from '../../src/channels/vk/gateway-client';
import { routedMessage } from '../../src/channels/vk/gateway-protocol';
import { createVkApi, type VkApiCall, type VkApi } from '../../src/channels/vk/api';
import { runGateway } from '../../src/gateway/service';
import { storageFixture } from './storage-fixture';
import { vkPollPages } from './vk-poll-pages';

export const wait = (check: () => unknown) =>
  vi.waitFor(() => expect(check()).toBeTruthy(), { interval: 15, timeout: 5000 });
export async function gatewayStand(
  options: {
    actions?: readonly ActionCapability[];
    request?: VkApiCall;
    media?: typeof fetch;
    uploads?: Pick<VkApi, 'uploadReplyPhoto' | 'uploadBridgeDocument' | 'uploadDocument'>;
  } = {},
) {
  const files = storageFixture();
  const socket = join(files.directory, 'vk.sock');
  const feed = vkPollPages();
  const sent: { method: string; params: Record<string, string | number> }[] = [];
  const seen: string[] = [];
  const community = 314,
    owner = 73;
  const group = 2000000041;
  const api = createVkApi(community, async (method, params, guard) => {
    if (guard?.allow && !(await guard.allow())) throw Error('denied');
    sent.push({ method, params });
    if (options.request) return options.request(method, params, guard);
    if (method === 'messages.send')
      return [{ peer_id: Number(params.peer_ids), conversation_message_id: sent.length + 100 }];
    return { items: [] };
  });
  let stop = new AbortController();
  let running: Promise<void> | undefined;
  let connected = false,
    attached = false;
  let bot: AbortController | undefined;
  let clientWork: Promise<void> | undefined;
  let snapshot: BotSnapshot = {
    ready: true,
    chats: [{ peer: group, generation: 1, allowed: true }],
  };
  async function start() {
    connected = false;
    stop = new AbortController();
    running = runGateway(
      {
        database: files.path,
        socket,
        community,
        owner,
        api: { ...api, ...options.uploads },
        transport: feed.transport,
        ...(options.actions && {
          actions: options.actions,
          catalog: {
            reactionChoices: [{ id: 2, label: 'Спасибо' }],
            stickerChoices: [{ id: 42, label: 'Да' }],
          },
        }),
        ...(options.media && { media: options.media }),
        status(online, penek) {
          attached = penek;
          connected = online;
        },
      },
      stop.signal,
    );
    await Promise.race([running, wait(() => connected)]);
  }
  async function startBot(accept: () => boolean = () => true) {
    bot = new AbortController();
    const client = gatewayClient({ socket, community, owner, snapshot: () => snapshot });
    let online = false;
    clientWork = client.transport.run(
      {
        async onGap() {
          online = false;
        },
        onResume() {
          online = true;
        },
        async onUpdates(batch) {
          for (const event of batch) {
            const message = routedMessage(event);
            if (message) seen.push(message.text);
          }
          return accept();
        },
      },
      bot.signal,
    );
    await wait(() => online && attached);
    return client;
  }
  async function stopBot() {
    bot?.abort();
    await clientWork;
  }
  async function stopGateway() {
    stop.abort();
    await running;
  }
  await start();
  return {
    group,
    connected: () => attached,
    files,
    socket,
    feed,
    sent,
    seen,
    start,
    startBot,
    stopBot,
    stopGateway,
    change(value: BotSnapshot) {
      snapshot = value;
    },
    async close() {
      await stopBot();
      await stopGateway();
      files.cleanup();
    },
  };
}
