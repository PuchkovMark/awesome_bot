import type { ChatId } from '../../contracts/identifiers';
import type { VkApiCall } from './api';
import { isVkGroupChat, vkChatId, vkId, vkRecord } from './normalize';
import { vkLocalId } from './outbound';
import { waitForVkRead } from './rate-limit';

/** Названия только запрошенных диалогов. VK также возвращает профили других участников. */
export async function readVkChatTitles(
  request: VkApiCall,
  ids: readonly ChatId[],
  signal: AbortSignal,
): Promise<Map<ChatId, string>> {
  const peers = new Set(
    ids.map(vkLocalId).filter((id): id is number => id !== undefined && id > 0),
  );
  const titles = new Map<ChatId, string>();
  if (!peers.size || signal.aborted) return titles;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
  const response = vkRecord(
    await waitForVkRead(
      request(
        'messages.getConversationsById',
        { peer_ids: [...peers].join(','), extended: 1 },
        {
          signal: deadline,
        },
      ),
      deadline,
    ),
  );
  if (!Array.isArray(response?.items)) return titles;
  const privatePeers = new Set<number>();
  function add(id: number, name: unknown) {
    if (typeof name !== 'string') return;
    const title = name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
    if (title) titles.set(vkChatId(id), Array.from(title).slice(0, 256).join(''));
  }
  for (const item of response.items) {
    const conversation = vkRecord(item);
    const peer = vkRecord(conversation?.peer);
    const id = vkId(peer?.id);
    if (!id || !peers.has(id)) continue;
    if (peer?.type === 'chat' && isVkGroupChat(id))
      add(id, vkRecord(conversation?.chat_settings)?.title);
    if (peer?.type === 'user' && !isVkGroupChat(id)) privatePeers.add(id);
  }
  if (Array.isArray(response.profiles)) {
    for (const item of response.profiles) {
      const profile = vkRecord(item);
      const id = vkId(profile?.id);
      if (!id || !privatePeers.has(id) || profile?.deactivated != null) continue;
      add(
        id,
        [profile?.first_name, profile?.last_name].filter((p) => typeof p === 'string').join(' '),
      );
    }
  }
  return titles;
}

/** На открытом списке смена счётчика не должна создавать запрос к VK на каждое сообщение. */
export function cachedVkChatTitles(request: VkApiCall, signal: AbortSignal) {
  const recent = new Map<ChatId, { until: number; title: string | undefined }>();
  return async (ids: readonly ChatId[]) => {
    const now = Date.now();
    const missing = ids.filter((id) => (recent.get(id)?.until ?? 0) <= now);
    const result = new Map<ChatId, string>();
    for (const id of ids) {
      const cached = recent.get(id);
      if (cached?.title && cached.until > now) result.set(id, cached.title);
    }
    if (missing.length) {
      const titles = await readVkChatTitles(request, missing, signal);
      for (const id of missing) {
        const title = titles.get(id);
        recent.delete(id);
        recent.set(id, { until: now + 60_000, title });
        if (title) result.set(id, title);
      }
      while (recent.size > 2048) recent.delete(recent.keys().next().value!);
    }
    return result;
  };
}
