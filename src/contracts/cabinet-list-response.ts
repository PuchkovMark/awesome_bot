import { vkId, type CabinetQuery } from './cabinet-bot';
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
export function mode(value: unknown) {
  return value === null || value === 'normal' || value === 'active' || value === 'silent';
}
function target(value: unknown, local: boolean) {
  if (
    !object(value) ||
    !vkId(value.chatId) ||
    !count(value.generation) ||
    ('todayMessages' in value && !count(value.todayMessages)) ||
    !(value.title === null || typeof value.title === 'string')
  )
    return false;
  if (local) return value.role === 'admin' || value.role === 'creator';
  return (
    value.platform === 'vk' &&
    (value.kind === 'private' || value.kind === 'group') &&
    count(value.revision) &&
    (value.state === 'active' || value.state === 'uncertain') &&
    typeof value.enabled === 'boolean' &&
    mode(value.mode) &&
    (value.startedAt === null || count(value.startedAt)) &&
    (value.reason === null ||
      value.reason === 'startup' ||
      value.reason === 'observation_lost' ||
      value.reason === 'first_seen' ||
      value.reason === 'membership_signal' ||
      value.reason === 'verification_uncertain') &&
    count(value.images) &&
    count(value.web)
  );
}

export function validListReply(
  query: Extract<CabinetQuery, { operation: 'member_chats' | 'chats' | 'local_chat' }>,
  v: unknown,
) {
  if (!object(v)) return false;
  switch (query.operation) {
    case 'member_chats':
    case 'chats':
      return (
        Array.isArray(v.chats) &&
        v.chats.every((row) => target(row, query.operation === 'member_chats')) &&
        (v.next === null || vkId(v.next)) &&
        (query.operation === 'member_chats' ||
          (Number.isSafeInteger(v.day) && Number.isSafeInteger(v.through)))
      );
    case 'local_chat':
      return (
        object(v.chat) &&
        target(v.chat, true) &&
        v.chat.chatId === query.chatId &&
        v.chat.generation === query.generation
      );
  }
}
