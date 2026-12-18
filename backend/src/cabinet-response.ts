import {
  cabinetProtocol,
  vkId,
  type CabinetResult,
  type CabinetQuery,
} from '../../src/contracts/cabinet-bot';
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function named(value: unknown, keys: string[]) {
  return object(value) && keys.every((k) => Object.hasOwn(value, k));
}
function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function mode(value: unknown) {
  return value === null || value === 'normal' || value === 'active' || value === 'silent';
}
function target(value: unknown, local: boolean) {
  if (
    !object(value) ||
    !vkId(value.chatId) ||
    !count(value.generation) ||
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
    count(value.web) &&
    (!('todayMessages' in value) || count(value.todayMessages))
  );
}
function shape(query: CabinetQuery, v: Record<string, unknown>) {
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
    case 'watch':
      return typeof v.cursor === 'string' && object(v.changes);
    case 'members':
      return (
        v.period === query.period &&
        Array.isArray(v.members) &&
        named(v, [
          'coverage',
          'from',
          'through',
          'points',
          'intervals',
          'next',
          'starts',
          'people',
          'rosterComplete',
          'snapshotAt',
          'total',
          'granularity',
        ])
      );
    case 'diagnostics':
      return [v.delivered, v.latest].every(
        (trace) => trace === null || named(trace, ['at', 'delivery', 'reason', 'cause', 'media']),
      );
    case 'report':
      return (
        v.period === query.period &&
        Array.isArray(v.points) &&
        named(v, [
          'from',
          'through',
          'split',
          'total',
          'granularity',
          'startedAt',
          'requestsStartedAt',
          'operationsStartedAt',
        ])
      );
    case 'local_report':
      return (
        v.section === query.section &&
        object(v.report) &&
        v.report.period === query.period &&
        Array.isArray(v.report.points) &&
        named(v.report, ['from', 'through', 'total', 'granularity', 'startedAt'])
      );
    case 'settings':
      return typeof v.enabled === 'boolean' && mode(v.mode);
    case 'budget':
      return (
        named(v.total, ['limit', 'confirmed', 'reserved', 'remaining', 'incompleteAttempts']) &&
        named(v.images, ['limit', 'authorLimit', 'remaining', 'decline']) &&
        named(v.period, ['from', 'through']) &&
        'initiative' in v
      );
    case 'prepare_reset':
    case 'show_reset':
    case 'confirm_reset':
    case 'reset_status':
    case 'cancel_reset':
      return (
        typeof v.ticket === 'string' &&
        (!('ticket' in query) || v.ticket === query.ticket) &&
        Number.isSafeInteger(v.expiresAt) &&
        (v.state === 'prepared' ||
          v.state === 'shown' ||
          v.state === 'confirmed' ||
          v.state === 'cancelled')
      );
    case 'command_status':
      return v.state === 'absent' || v.state === 'done' || v.state === 'working';
    case 'continue_chat':
    case 'set_budget':
    case 'set_chat_mode':
    case 'set_chat_enabled':
      return v.state === 'done' || v.state === 'working';
  }
}
export function compatibleReply(query: CabinetQuery, data: unknown): data is CabinetResult {
  if (!object(data) || ('protocol' in data && data.protocol !== cabinetProtocol)) return false;
  if (data.ok === false)
    return (
      data.error === 'forbidden' ||
      data.error === 'invalid_request' ||
      data.error === 'stale_request' ||
      data.error === 'unavailable' ||
      data.error === 'outcome_unknown' ||
      data.error === 'not_sent'
    );
  return data.ok === true && object(data.value) && shape(query, data.value);
}
