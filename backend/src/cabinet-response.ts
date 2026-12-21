import { validReportReply } from '../../src/contracts/cabinet-report-response';
import { mode, validListReply } from '../../src/contracts/cabinet-list-response';
import {
  cabinetProtocol,
  validResetCard,
  type CabinetResult,
  type CabinetQuery,
} from '../../src/contracts/cabinet-bot';
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function named(value: unknown, keys: string[]) {
  return object(value) && keys.every((k) => Object.hasOwn(value, k));
}
function shape(query: CabinetQuery, v: Record<string, unknown>) {
  switch (query.operation) {
    case 'member_chats':
    case 'chats':
    case 'local_chat':
      return validListReply(query, v);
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
    case 'local_report':
      return validReportReply(query, v);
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
      return validResetCard(query, v);
    case 'command_status':
      return (
        v.state === 'interrupted' ||
        v.state === 'absent' ||
        v.state === 'done' ||
        v.state === 'working'
      );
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
