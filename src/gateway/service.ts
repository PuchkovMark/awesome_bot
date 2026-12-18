import { createVkLongPoll, type VkPollTransport } from '../channels/vk/long-poll';
import { createVkSdkApi, type VkApi } from '../channels/vk/api';
import { openGatewayStore } from './storage';
import { chatAccess } from './availability';
import { openOwnerRouting, type OwnerRouting } from './routing';
import { listenBot, type BotPeers } from './peers';
import { botOperations } from './operations';
import { gatewayInbound } from './inbound';

import type { ActionCatalog } from '../channels/vk/gateway-protocol';
import type { PersonalMedia } from './private-delivery';
import type { ActionCapability } from '../contracts/actions';
export interface GatewayOptions {
  actions?: readonly ActionCapability[];
  catalog?: ActionCatalog;
  personal?: readonly PersonalMedia[];
  database: string;
  community: number;
  owner: number;
  socket: string;
  bridgeSocket?: string;
  codexSocket?: string;
  operatorSocket?: string;
  token?: string;
  api?: VkApi;
  transport?: VkPollTransport;
  media?: typeof fetch;
  status?: (connected: boolean, penek: boolean) => void;
}

export async function runGateway(options: GatewayOptions, signal: AbortSignal) {
  const { database, community, owner: peer, socket } = options;
  if (!options.api && !options.token) throw Error('VK_TOKEN');
  const store = openGatewayStore(database, community);
  let owner: OwnerRouting | undefined;
  let peers: BotPeers | undefined;
  let timer: NodeJS.Timeout | undefined;
  const controller = new AbortController();
  const stop = AbortSignal.any([signal, controller.signal]);
  try {
    const api =
      options.api ??
      createVkSdkApi(community, options.token!, stop, ({ stage, reason, httpStatus }) => {
        console.error(
          JSON.stringify({ event: 'vk_document_upload_failed', stage, reason, httpStatus }),
        );
      });
    const access = chatAccess(store.db);
    const transport = options.transport ?? createVkLongPoll({ api });
    let connected = false;
    const gap = store.db.prepare('SELECT gap FROM gateway_stream WHERE id=1').pluck();
    const routes = await openOwnerRouting({
      db: store.db,
      community,
      peer,
      api,
      signal: stop,
      botReady: () => peers?.ready() ?? false,
      ...(options.actions && { actions: options.actions }),
      ...(options.personal && { personal: options.personal }),
      ...(options.media && { media: options.media }),
      ...(options.bridgeSocket && { bridgeSocket: options.bridgeSocket }),
      ...(options.codexSocket && { codexSocket: options.codexSocket }),
      ...(options.operatorSocket && { operatorSocket: options.operatorSocket }),
    });
    owner = routes;
    const report = () => options.status?.(connected, !!peers?.ready());
    peers = await listenBot({
      changed: report,
      socket,
      community,
      owner: peer,
      access,
      status: () => ({ connected, gap: Number(gap.get()) }),
      ...(options.actions && { actions: options.actions }),
      ...(options.catalog && { catalog: options.catalog }),
      operations: (client, extensions) =>
        botOperations(store.db, routes, access, client, options.media, extensions, options.catalog),
    });
    const inbound = gatewayInbound({ store, peers, owner, api, access, community, signal: stop });
    inbound.cleanup();
    timer = setInterval(() => {
      inbound.cleanup();
      report();
    }, 30000);
    await transport.run(
      {
        openCheckpoint: () => store.checkpoint,
        async onGap() {
          connected = false;
          report();
          await peers?.pulse();
        },
        onResume() {
          connected = true;
          report();
          routes.resume();
          if (peers) void peers.pulse().catch(() => {});
        },
        onUpdates: inbound.onUpdates,
        inspect: inbound.inspect,
        beforeReplay: inbound.beforeReplay,
      },
      stop,
    );
  } finally {
    controller.abort();
    clearInterval(timer);
    await peers?.close();
    await owner?.close();
    store.close();
  }
}
