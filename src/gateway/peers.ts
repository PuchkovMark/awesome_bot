import { createServer } from 'node:net';
import { once } from 'node:events';
import { chmod } from 'node:fs/promises';
import { removeStaleSocket } from '../app/unix-socket';
import {
  type ActionCatalog,
  actionVersion,
  planVersion,
  birthdayVersion,
  moderationVersion,
  gatewayPeer,
  type GatewayHandler,
  type GatewayPeer,
} from '../channels/vk/gateway-protocol';
import { vkRecord } from '../channels/vk/normalize';
import type { Access } from './availability';

import type { ActionCapability } from '../contracts/actions';
interface PeerOptions {
  actions?: readonly ActionCapability[];
  catalog?: ActionCatalog;
  socket: string;
  community: number;
  owner: number;
  access: Access;
  status: () => { connected: boolean; gap: number };
  changed: () => void;
  operations: (peer: GatewayPeer, extensions?: readonly ActionCapability[]) => GatewayHandler;
}
export async function listenBot(options: PeerOptions) {
  await removeStaleSocket(options.socket);
  let live: GatewayPeer | undefined;
  let enabled = false;
  let actions: readonly ActionCapability[] | undefined;
  let confirmed = false;
  let lastUpdate = 0;
  let generation = 0;
  const sessions = new Set<GatewayPeer>();
  function snapshot(data: unknown) {
    const status = vkRecord(data);
    if (!status || typeof status.ready !== 'boolean') throw Error('gateway_snapshot');
    options.access.update(status.chats);
    const changed = enabled !== status.ready;
    enabled = status.ready;
    lastUpdate = performance.now();
    if (changed && live && confirmed) options.changed();
  }
  const server = createServer((socket) => {
    let birthdays = false;
    let moderation = false;
    let operations: GatewayHandler | undefined;
    const peer = gatewayPeer(socket, (operation, data, signal) => {
      if (operation === 'hello' && !live) {
        const hello = vkRecord(data);
        if (
          hello?.community !== options.community ||
          hello.owner !== options.owner ||
          hello.role !== 'penek'
        )
          throw Error('gateway_identity');
        actions = hello.actions === actionVersion ? (options.actions ?? []) : undefined;
        birthdays = hello.birthdays === birthdayVersion;
        moderation = hello.moderation === moderationVersion;
        operations = options.operations(peer, actions);
        live = peer;
        return {
          ...options.status(),
          ...(birthdays && { birthdays: birthdayVersion }),
          ...(moderation && { moderation: moderationVersion }),
          ...(actions && { actions: actionVersion, extensions: actions, catalog: options.catalog }),
          ...(hello.plan === planVersion && actions?.includes('edit') && { plan: planVersion }),
        };
      }
      if (!operations || peer !== live) throw Error('gateway_peer');
      if (operation === 'snapshot') {
        snapshot(data);
        if (!confirmed) {
          confirmed = true;
          generation++;
          clearTimeout(deadline);
          options.changed();
        }
        return true;
      }
      if (operation === 'birthdays' && (!birthdays || !confirmed || !enabled))
        throw Error('unsupported_operation');
      if (operation === 'moderate' && !moderation) throw Error('unsupported_operation');
      return operations(operation, data, signal);
    });
    sessions.add(peer);
    const deadline = setTimeout(peer.close, 2500);
    void peer.closed.then(() => {
      clearTimeout(deadline);
      sessions.delete(peer);
      if (peer === live) {
        live = undefined;
        enabled = false;
        confirmed = false;
        options.changed();
      }
    }, peer.close);
  });
  server.maxConnections = 6;
  server.listen(options.socket);
  await once(server, 'listening');
  await chmod(options.socket, 0o660);
  let probing: Promise<void> | undefined;
  async function probe(peer: GatewayPeer) {
    try {
      const status = await peer.call('pulse', options.status(), 1400);
      if (live === peer) snapshot(status);
    } catch {
      peer.close();
    }
  }
  async function pulse() {
    if (!live || !confirmed) return;
    probing ??= probe(live).finally(() => {
      probing = undefined;
    });
    return probing;
  }
  const timer = setInterval(() => {
    void pulse().catch(() => {});
  }, 900);
  return {
    supports(cap: ActionCapability) {
      return !!live && !!actions?.includes(cap);
    },
    get current() {
      return confirmed && performance.now() - lastUpdate < 2400 ? live : undefined;
    },
    get generation() {
      return generation;
    },
    ready: () => confirmed && !!live && enabled && performance.now() - lastUpdate < 2400,
    pulse,
    async close() {
      clearInterval(timer);
      for (const peer of sessions) peer.close();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    },
  };
}
export type BotPeers = Awaited<ReturnType<typeof listenBot>>;
