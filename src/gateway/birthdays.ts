import { isVkGroupChat, vkRecord } from '../channels/vk/normalize';
import type { VkApi } from '../channels/vk/api';
import { VkRequestCancelled } from '../channels/vk/rate-limit';
import { parseBirthday } from '../core/birthdays/sources';
import type { Access } from './availability';
import { vkUserNumber } from '../contracts/vk-user';

export async function readBirthdays(
  api: VkApi,
  access: Access,
  data: unknown,
  signal: AbortSignal,
) {
  const request = vkRecord(data);
  const target = request?.peer;
  const users = request?.users;
  if (
    !request ||
    Object.keys(request).some((key) => !['peer', 'generation', 'users'].includes(key)) ||
    typeof target !== 'number' ||
    !Number.isSafeInteger(target) ||
    !isVkGroupChat(target) ||
    !Array.isArray(users) ||
    !users.length ||
    users.length > 100 ||
    new Set(users).size !== users.length ||
    !users.every((id) => vkUserNumber(id) !== undefined)
  )
    throw new VkRequestCancelled();
  const isCurrent = () => {
    const row = access.check(target);
    return (
      !signal.aborted && !!row?.verified && !!row.allowed && row.generation === request.generation
    );
  };
  if (!isCurrent()) throw new VkRequestCancelled();
  const roster = vkRecord(
    await api.request(
      'messages.getConversationMembers',
      { peer_id: target, member_ids: users.join(',') },
      { signal, isCurrent },
    ),
  );
  if (!isCurrent() || !Array.isArray(roster?.items)) throw new VkRequestCancelled();
  const members = new Set(roster.items.map((row) => vkRecord(row)?.member_id));
  const ids = users.filter((id) => members.has(id));
  const response = ids.length
    ? await api.request(
        'users.get',
        { user_ids: ids.join(','), fields: 'bdate' },
        { signal, isCurrent },
      )
    : [];
  if (!isCurrent() || !Array.isArray(response)) throw new VkRequestCancelled();
  const results = new Map<number, { id: number; day?: number; month?: number }>();
  for (const item of response) {
    const row = vkRecord(item);
    if (!row || typeof row.id !== 'number' || !ids.includes(row.id) || results.has(row.id))
      throw new VkRequestCancelled();
    if (row.deactivated) continue;
    if (row.bdate === undefined || row.bdate === '') results.set(row.id, { id: row.id });
    else if (typeof row.bdate === 'string' && /^\d{1,2}\.\d{1,2}(?:\.\d{4})?$/u.test(row.bdate)) {
      const date = parseBirthday(row.bdate);
      if (date) results.set(row.id, { id: row.id, ...date });
    }
  }
  return [...results.values()];
}
