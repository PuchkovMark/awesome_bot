import { VkApiError, type VkApi } from './api';
import { isVkGroupChat, vkCmid, vkId, vkRecord } from './normalize';
import type { UserId } from '../../contracts/identifiers';

export interface HistoricalMovement {
  user: UserId;
  at: number;
  change: 'joined' | 'left' | 'removed';
}
type Read = Pick<VkApi, 'request'>;
function human(value: unknown) {
  const id = vkId(value);
  return id !== undefined && id > 0 && !isVkGroupChat(id) ? id : undefined;
}
function time(value: unknown) {
  return typeof value === 'number' && value > 0 && Number.isSafeInteger(value * 1000)
    ? value * 1000
    : undefined;
}
function action(row: Record<string, unknown>, peer: number): HistoricalMovement | undefined {
  if (row.peer_id !== peer || !vkCmid(row.conversation_message_id)) return;
  const a = vkRecord(row.action),
    at = time(row.date);
  if (!a || !at) return;
  const byLink = a.type === 'chat_invite_user_by_link';
  const person = human(a.member_id ?? (byLink ? row.from_id : undefined));
  if (!person) return;
  if (byLink) return { user: `vk:${person}`, at, change: 'joined' };
  const actor = vkId(row.from_id);
  if (a.type === 'chat_kick_user' && actor !== undefined)
    return { user: `vk:${person}`, at, change: actor === person ? 'left' : 'removed' };
}

// Все источники возвращают только факты движения. Тексты переписки и профили не сохраняются.
export async function readVkMembershipHistory(
  api: Read,
  peer: number,
  known: readonly number[],
  from: number,
  through: number,
  historyFrom: number,
) {
  const messages = new Map<number, HistoricalMovement>();
  const roster = new Map<string, HistoricalMovement>();
  const key = (e: HistoricalMovement) => [e.user, e.at, e.change].join('/');
  function recordMessage(row: Record<string, unknown>, lower: number) {
    const fact = action(row, peer),
      id = vkCmid(row.conversation_message_id);
    if (fact && id && fact.at >= lower && fact.at <= through) messages.set(id, fact);
  }
  function items(value: unknown) {
    const page = vkRecord(value);
    if (!Array.isArray(page?.items)) throw Error('VK не вернул список.');
    return page.items.map(vkRecord).filter((r) => r !== undefined);
  }
  let historyAvailable = true;
  let previousOldest = Infinity;
  try {
    for (let offset = 0; ;) {
      const rows = items(
        await api.request('messages.getHistory', { peer_id: peer, count: 200, offset }, {}),
      );
      for (const row of rows) recordMessage(row, historyFrom);
      if (rows.length < 200) break;
      const last = rows.at(-1)!;
      const oldest = vkCmid(last.conversation_message_id);
      if (!oldest || oldest >= previousOldest) throw Error('Пагинация истории VK остановилась.');
      if ((time(last.date) ?? Infinity) < historyFrom) break;
      previousOldest = oldest;
      offset += rows.length;
    }
  } catch (error) {
    if (!(error instanceof VkApiError) || ![7, 15, 917].includes(error.code ?? 0)) throw error;
    historyAvailable = false;
  }
  for (let i = 0; i < known.length; i += 100) {
    const part = known.slice(i, i + 100);
    const rows = items(
      await api.request(
        'messages.getByConversationMessageId',
        {
          peer_id: peer,
          conversation_message_ids: part.join(','),
        },
        {},
      ),
    );
    for (const row of rows)
      if (part.includes(vkCmid(row.conversation_message_id) ?? -1)) recordMessage(row, from);
  }
  let expected: number | undefined;
  for (let offset = 0; ;) {
    const raw = vkRecord(
      await api.request(
        'messages.getConversationMembers',
        { peer_id: peer, count: 200, offset },
        {},
      ),
    );
    const rows = items(raw),
      count = raw?.count;
    if (
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      (expected !== undefined && count !== expected) ||
      rows.length > 200 ||
      offset + rows.length > count
    )
      throw Error('Состав изменился во время чтения VK.');
    expected = count;
    for (const row of rows) {
      const person = human(row.member_id),
        at = time(row.join_date);
      if (person && at && at >= from && at <= through) {
        const fact: HistoricalMovement = { user: `vk:${person}`, at, change: 'joined' };
        roster.set(key(fact), fact);
      }
    }
    offset += rows.length;
    if (offset === count) break;
    if (!rows.length) throw Error('VK вернул неполный состав.');
  }
  const groups = new Map<string, HistoricalMovement & { occurrences: number }>();
  for (const fact of messages.values()) {
    const id = key(fact),
      previous = groups.get(id);
    groups.set(id, { ...fact, occurrences: (previous?.occurrences ?? 0) + 1 });
  }
  // Дата из состава и служебное сообщение могут описывать одно вступление.
  for (const [id, fact] of roster) if (!groups.has(id)) groups.set(id, { ...fact, occurrences: 1 });
  return { movements: [...groups.values()], historyAvailable };
}
