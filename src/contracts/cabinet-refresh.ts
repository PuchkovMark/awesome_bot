import type { CabinetLiveSnapshot, CabinetWatch } from './cabinet-live';

export const refreshProtocol = 1;
const blocks = {
  list: ['list'],
  mine: [],
  access: [],
  details: [],
  overview: ['participants', 'messages'],
  conversation: ['messages', 'movements'],
  members: ['participants', 'profile'],
  activity: ['reports'],
  tokens: ['reports'],
  diagnostics: ['diagnostics'],
  budget: ['budget'],
  polls: ['polls'],
  memory: ['memory'],
} as const;
export type RefreshTopic = keyof typeof blocks;

export function validTopic(
  value: unknown,
  view: CabinetWatch['view'],
  target: boolean,
): value is RefreshTopic {
  return (
    typeof value === 'string' &&
    Object.hasOwn(blocks, value) &&
    target !== (value === 'list' || value === 'mine') &&
    (view === 'owner' || !['details', 'budget', 'diagnostics'].includes(value))
  );
}

export function validRefresh(topic: RefreshTopic, value: unknown): value is CabinetLiveSnapshot {
  if (
    !value ||
    typeof value !== 'object' ||
    !('topic' in value) ||
    value.topic !== topic ||
    !('cursor' in value) ||
    !('changes' in value) ||
    Object.keys(value).length !== 3
  )
    return false;
  const stamp = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(v);
  const changes = value.changes;
  if (!stamp(value.cursor) || !changes || typeof changes !== 'object' || Array.isArray(changes))
    return false;
  const keys = ['settings', ...blocks[topic]];
  return (
    Object.keys(changes).length === keys.length &&
    Object.entries(changes).every(([k, v]) => keys.includes(k) && stamp(v))
  );
}
