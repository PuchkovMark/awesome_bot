import { gatewayClient, type BotSnapshot } from '../channels/vk/gateway-client';
import { createVkChannel } from '../channels';
import type { VkChannelOptions } from '../channels';
import { vkLocalId } from '../channels/vk/outbound';

export function createBotChannel(
  options: VkChannelOptions & {
    gatewaySocket?: string;
    personaReplies: NonNullable<VkChannelOptions['personaReplies']>;
  },
  dependencies: Parameters<typeof createVkChannel>[1],
  ready: () => boolean,
  snapshot: () => BotSnapshot['chats'],
) {
  if (!options.gatewaySocket) return createVkChannel(options, dependencies);
  const owner = options.owner && vkLocalId(options.owner);
  if (!owner || options.token) throw Error('gateway_credentials');
  const remote = gatewayClient({
    socket: options.gatewaySocket,
    community: options.groupId,
    owner,
    snapshot: () => ({ ready: ready(), chats: snapshot() }),
  });
  return createVkChannel({ ...options, gatewayOwner: owner }, remote);
}
