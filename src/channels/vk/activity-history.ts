import { setTimeout as sleep } from 'node:timers/promises';
import { type VkApi } from './api';
import { vkCmid, vkRecord } from './normalize';

export interface KnownActivityMessage {
  id: number;
  cmid: string;
  user: string;
  at: number;
}

export async function verifyActivityBatch(
  api: Pick<VkApi, 'request'>,
  peer: number,
  known: KnownActivityMessage[],
  current: () => boolean,
  signal?: AbortSignal,
) {
  const excluded = new Set<number>();
  const confirmed = new Set<number>();
  const valid = known.filter((row) => {
    if (vkCmid(Number(row.cmid)) && String(Number(row.cmid)) === row.cmid) return true;
    excluded.add(row.id);
    return false;
  });
  for (let offset = 0; offset < valid.length; offset += 100) {
    if (offset) await sleep(2000, undefined, { signal });
    if (!current()) throw Error('Подключение изменилось во время чтения VK.');
    const batch = new Map(valid.slice(offset, offset + 100).map((row) => [row.cmid, row]));
    const page = vkRecord(
      await api.request(
        'messages.getByConversationMessageId',
        {
          peer_id: peer,
          conversation_message_ids: [...batch.keys()].join(','),
        },
        signal ? { signal, isCurrent: current } : {},
      ),
    );
    if (!Array.isArray(page?.items) || page.count !== page.items.length)
      throw Error('VK вернул неполную страницу.');
    for (const item of page.items) {
      const row = vkRecord(item);
      const cmid = String(vkCmid(row?.conversation_message_id));
      const source = batch.get(cmid);
      if (!row || row.peer_id !== peer || !source) throw Error('VK вернул другую страницу.');
      batch.delete(cmid);
      if (
        row.action == null &&
        !row.deleted &&
        !row.is_deleted &&
        typeof row.from_id === 'number' &&
        row.from_id > 0 &&
        source.user === 'vk:' + row.from_id &&
        typeof row.date === 'number' &&
        source.at === row.date * 1000
      )
        confirmed.add(source.id);
      else excluded.add(source.id);
    }
  }
  return { confirmed, excluded };
}
