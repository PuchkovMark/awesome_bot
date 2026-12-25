import { integer, record, list, bool, nullable, text } from './cabinet-controls';
import type { CabinetTarget } from './cabinet-bot';
import type { CabinetLiveSnapshot, CabinetWatch } from './cabinet-live';

export const refreshProtocol = 1;
const blocks = {
  list: ['list'],
  mine: [],
  access: [],
  details: [],
  overview: ['participants', 'messages'],
  overview_reports: ['participants', 'messages', 'reports'],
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

export function refreshKeys(topic: RefreshTopic) {
  return ['settings', ...blocks[topic]];
}
export function guardedTopic(topic: RefreshTopic) {
  return (
    topic === 'access' ||
    topic === 'mine' ||
    topic === 'polls' ||
    topic === 'memory' ||
    topic === 'members'
  );
}
export function validRefresh(
  topic: RefreshTopic,
  value: unknown,
  guard = false,
): value is CabinetLiveSnapshot {
  if (
    !value ||
    typeof value !== 'object' ||
    !('topic' in value) ||
    value.topic !== topic ||
    !('cursor' in value) ||
    !('changes' in value) ||
    Object.keys(value).length !== (guard ? 4 : 3)
  )
    return false;
  const stamp = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(v);
  if (guard && (!guardedTopic(topic) || !('guard' in value) || !stamp(value.guard))) return false;
  const changes = value.changes;
  if (!stamp(value.cursor) || !changes || typeof changes !== 'object' || Array.isArray(changes))
    return false;
  const keys = refreshKeys(topic);
  return (
    Object.keys(changes).length === keys.length &&
    Object.entries(changes).every(([k, v]) => keys.includes(k) && stamp(v))
  );
}

export type PanelQuery = CabinetTarget & {
  operation: 'panel_metrics';
  view: CabinetWatch['view'];
  polls: { id: number; signature: string }[] | null;
};
export type PanelMetrics = {
  history: number | null;
  votes: { id: number; counts: number[]; closed: boolean }[];
};
const checkPoll = record({ id: integer, signature: text });
export function validPolls(value: unknown): value is PanelQuery['polls'] {
  return (
    value === null ||
    (Array.isArray(value) &&
      value.length > 0 &&
      value.length <= 25 &&
      value.every((p) => checkPoll(p) && p.id > 0 && /^[0-9a-f]{64}$/u.test(p.signature)) &&
      new Set(value.map((p) => p.id)).size === value.length)
  );
}
const panelShape = record({
  history: nullable(integer),
  votes: list(record({ id: integer, closed: bool, counts: list(integer) })),
});
export function validPanel(query: PanelQuery, data: unknown): data is PanelMetrics {
  if (!panelShape(data)) return false;
  const { polls } = query;
  if (!polls) return data.history !== null && data.votes.length === 0;
  return (
    data.history === null &&
    data.votes.length <= polls.length &&
    new Set(data.votes.map((v) => v.id)).size === data.votes.length &&
    data.votes.every(
      (v) => polls.some((p) => p.id === v.id) && v.counts.length >= 2 && v.counts.length <= 9,
    )
  );
}
