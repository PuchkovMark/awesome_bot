import {
  guardedTopic,
  validTopic,
  validPolls,
  type PanelQuery,
  type PanelMetrics,
} from './cabinet-refresh';
import { reminderQuery, type ReminderQuery, type CabinetSchedule } from './cabinet-reminders';
import { controlQuery, controlReceipt } from './cabinet-controls';
import type { CabinetWatch, CabinetLiveSnapshot } from './cabinet-live';
import { memberSortFields, memberUpdate } from './cabinet-participants';
import { cabinetPeriods, type CabinetPeriod, type CabinetReport } from './cabinet-reports';
import type { CabinetSectionResult, ReportSection } from './cabinet-report-section';
import type {
  MemberChat,
  MemberSort,
  MemberChatList,
  MemberReport,
  MemberQuery,
} from './cabinet-participants';
import type { ChatId, UserId } from './identifiers';
import type { ConnectionPauseReason } from './lifecycle';

export const cabinetProtocol = 1;
export const budgetWriteProtocol = 1;
export const cabinetRemindersProtocol = 1;
export const cabinetControlsProtocol = 1;
export const cabinetOwnerControlsProtocol = 1;
export const cabinetReadinessPath = '/v1/ready';
export type CabinetReadiness = 'ready' | 'compatible' | 'unknown' | 'incompatible' | 'unavailable';
export interface CabinetChat {
  chatId: ChatId;
  generation: number;
  revision: number;
  title: string | null;
  platform: 'vk';
  kind: 'group' | 'private';
  mode: 'silent' | 'normal' | 'active' | null;
  enabled: boolean;
  state: 'active' | 'uncertain';
  reason: ConnectionPauseReason | null;
  startedAt: number | null;
  images: number;
  web: number;
  todayMessages?: number;
}
export interface CabinetChats {
  chats: CabinetChat[];
  next: ChatId | null;
  day: number;
  through: number;
}
export interface CabinetTarget {
  chatId: ChatId;
  generation: number;
}
export interface CabinetTrace {
  at: number;
  delivery: string;
  reason: string;
  cause: string | null;
  media: readonly import('./media-activity').MediaActivity[];
}
export interface CabinetDiagnostics {
  delivered: CabinetTrace | null;
  latest: CabinetTrace | null;
}
export interface CabinetSettings {
  enabled: boolean;
  mode: CabinetChat['mode'];
}
export interface CommandWrite {
  state: 'working' | 'done';
}
export interface CommandProgress {
  state: CommandWrite['state'] | 'absent' | 'interrupted';
}
export function validBudget(value: unknown): value is CabinetBudget {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<CabinetBudget>;
  return (
    validBalance(row.total) &&
    (row.initiative === null || validBalance(row.initiative)) &&
    typeof row.period?.from === 'number' &&
    typeof row.period.through === 'number' &&
    typeof row.images?.limit === 'number' &&
    typeof row.images.authorLimit === 'number' &&
    typeof row.images.remaining === 'number' &&
    'decline' in row.images
  );
}

function validBalance(value: unknown): value is CabinetBalance {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<CabinetBalance>;
  const count = (n: unknown) =>
    typeof n === 'string'
      ? /^\d+$/.test(n)
      : typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  return (
    (data.configured === undefined ||
      data.configured === null ||
      (typeof data.configured === 'number' && count(data.configured))) &&
    [data.limit, data.confirmed, data.reserved, data.remaining].every(count) &&
    (data.defaultLimit === undefined || count(data.defaultLimit)) &&
    typeof data.incompleteAttempts === 'number' &&
    count(data.incompleteAttempts)
  );
}
export interface CabinetBalance {
  configured?: number | null;
  defaultLimit?: string | number;
  limit: string | number;
  confirmed: string | number;
  reserved: string | number;
  remaining: string | number;
  incompleteAttempts: number;
}
export interface CabinetBudget {
  total: CabinetBalance;
  initiative: CabinetBalance | null;
  period: { from: number; through: number };
  images: {
    limit: number;
    authorLimit: number;
    remaining: number;
    decline: { reason: 'author' | 'chat' | 'both'; at: number } | null;
  };
}
export type BudgetChange = CabinetTarget & {
  operation: 'set_budget';
  expected?: number | null;
  requestId: string;
  field: 'total' | 'initiative';
  value: number | null;
};
export type CabinetChange =
  | BudgetChange
  | (CabinetTarget & { requestId: string } & (
        | { operation: 'continue_chat'; revision: number }
        | { operation: 'set_chat_enabled'; enabled: boolean }
        | { operation: 'set_chat_mode'; mode: NonNullable<CabinetChat['mode']> }
      ));
export type ResetQuery = CabinetTarget & { revision: number; requestId: string } & (
    | { operation: 'prepare_reset' }
    | {
        operation: 'show_reset' | 'confirm_reset' | 'cancel_reset' | 'reset_status';
        ticket: string;
      }
  );
export interface ResetCard {
  ticket: string;
  state: 'prepared' | 'shown' | 'confirmed' | 'cancelled';
  expiresAt: number;
}
export function validResetCard(query: ResetQuery, value: unknown): value is ResetCard {
  if (
    !value ||
    typeof value !== 'object' ||
    !('ticket' in value) ||
    typeof value.ticket !== 'string' ||
    ('ticket' in query && query.ticket !== value.ticket) ||
    !('expiresAt' in value) ||
    !Number.isSafeInteger(value.expiresAt) ||
    !('state' in value)
  )
    return false;
  return (
    value.state === 'prepared' ||
    value.state === 'shown' ||
    value.state === 'confirmed' ||
    value.state === 'cancelled'
  );
}
export type CabinetValue =
  | CabinetSchedule
  | import('./cabinet-controls').ControlState
  | import('./cabinet-controls').ControlOutcome
  | CabinetSectionResult
  | { chat: MemberChat }
  | CabinetLiveSnapshot
  | MemberChatList
  | MemberReport
  | PanelMetrics
  | import('./cabinet-participants').MemberPermission
  | import('./cabinet-participants').MemberMetrics
  | import('./cabinet-participants').MemberDrawings
  | import('./cabinet-participants').MemberCardData
  | import('./cabinet-participants').MemberImageData
  | CabinetReport
  | CabinetBudget
  | ResetCard
  | CabinetChats
  | CabinetDiagnostics
  | CabinetSettings
  | CommandProgress;
export type CabinetQuery =
  | ReminderQuery
  | import('./cabinet-controls').ControlsQuery
  | ({ operation: 'local_chat' } & CabinetTarget)
  | ({ operation: 'local_report'; section: ReportSection; period: CabinetPeriod } & CabinetTarget)
  | CabinetWatch
  | MemberQuery
  | PanelQuery
  | import('./cabinet-participants').MemberUpdate
  | import('./cabinet-participants').MemberRead
  | { operation: 'chats'; after?: ChatId }
  | ({ operation: 'diagnostics' } & CabinetTarget)
  | ({ operation: 'report'; period: CabinetPeriod } & CabinetTarget)
  | ({ operation: 'settings' } & CabinetTarget)
  | ({ operation: 'budget' } & CabinetTarget)
  | CabinetChange
  | ResetQuery
  | ({ operation: 'command_status'; requestId: string } & CabinetTarget);
export function changesCabinet(query: CabinetQuery) {
  return (
    'requestId' in query &&
    !controlReceipt(query.operation) &&
    query.operation !== 'command_status' &&
    query.operation !== 'reset_status'
  );
}
export type CabinetResult =
  | { ok: true; value: CabinetValue }
  | {
      ok: false;
      error:
        | 'invalid_request'
        | 'forbidden'
        | 'unavailable'
        | 'stale_request'
        | 'not_sent'
        | 'outcome_unknown';
    };
export type CabinetCall = (
  actor: UserId,
  query: CabinetQuery,
  binding?: string,
  signal?: AbortSignal,
) => Promise<CabinetResult>;

export function vkId(input: unknown): input is ChatId {
  return (
    typeof input === 'string' &&
    /^vk:[1-9][0-9]{0,15}$/u.test(input) &&
    Number.isSafeInteger(Number(input.slice(3)))
  );
}
export function cabinetQuery(value: Record<string, unknown>): CabinetQuery | undefined {
  if (reminderQuery(value)) return value;
  if (value.operation === 'watch') {
    if (
      (value.view !== 'owner' && value.view !== 'local') ||
      !Object.keys(value).every((key) =>
        ['operation', 'view', 'chatId', 'generation', 'cursor', 'topic', 'guard'].includes(key),
      ) ||
      (value.cursor !== undefined &&
        (typeof value.cursor !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(value.cursor)))
    )
      return;
    const topic = value.topic;
    if (topic !== undefined && !validTopic(topic, value.view, value.chatId !== undefined)) return;
    if (
      value.guard !== undefined &&
      (value.guard !== true ||
        !topic ||
        !guardedTopic(topic) ||
        ((topic === 'mine' || topic === 'access') && value.cursor !== undefined))
    )
      return;
    const base = {
      ...(value.guard === true && { guard: true as const }),
      operation: 'watch' as const,
      ...(topic && { topic }),
      view: value.view,
      ...(typeof value.cursor === 'string' && { cursor: value.cursor }),
    } satisfies CabinetWatch;
    if (value.chatId === undefined && value.generation === undefined) return base;
    if (
      vkId(value.chatId) &&
      typeof value.generation === 'number' &&
      Number.isSafeInteger(value.generation) &&
      value.generation > 0
    )
      return { ...base, chatId: value.chatId, generation: value.generation };
    return;
  }
  if (
    (value.operation === 'chats' || value.operation === 'member_chats') &&
    Object.keys(value).every((k) => k === 'operation' || k === 'after') &&
    (value.after === undefined || vkId(value.after))
  ) {
    return value.after === undefined
      ? { operation: value.operation }
      : { operation: value.operation, after: value.after };
  }
  if (
    !vkId(value.chatId) ||
    typeof value.generation !== 'number' ||
    !Number.isSafeInteger(value.generation) ||
    value.generation < 1
  )
    return;
  const target = { chatId: value.chatId, generation: value.generation };
  const controls = controlQuery(target, value);
  if (controls) return controls;
  const count = Object.keys(value).length;
  if (
    value.operation === 'panel_metrics' &&
    count === 5 &&
    (value.view === 'local' || value.view === 'owner') &&
    validPolls(value.polls)
  )
    return { ...target, operation: 'panel_metrics', view: value.view, polls: value.polls };
  if (value.operation === 'local_chat' && count === 3)
    return { ...target, operation: 'local_chat' };
  if (
    value.operation === 'local_report' &&
    count === 5 &&
    (value.section === 'activity' || value.section === 'tokens') &&
    cabinetPeriods.some((period) => period === value.period)
  ) {
    return {
      ...target,
      operation: 'local_report',
      section: value.section,
      period: value.period as CabinetPeriod,
    };
  }
  if (
    (memberUpdate(value.operation) ||
      value.operation === 'member_card' ||
      value.operation === 'member_image') &&
    vkId(value.user) &&
    (value.view === 'local' || value.view === 'owner') &&
    cabinetPeriods.some((p) => p === value.period)
  ) {
    const selected = {
      ...target,
      user: value.user,
      view: value.view as 'local' | 'owner',
      period: value.period as CabinetPeriod,
    };
    if (
      (memberUpdate(value.operation) || value.operation === 'member_card') &&
      count === 7 &&
      typeof value.offset === 'number' &&
      Number.isSafeInteger(value.offset) &&
      value.offset >= 0 &&
      value.offset % 12 === 0
    )
      return { ...selected, operation: value.operation, offset: value.offset };
    if (
      value.operation === 'member_image' &&
      count === 8 &&
      typeof value.preview === 'boolean' &&
      typeof value.key === 'string' &&
      /^(?:profile-[a-f0-9]{16}|drawing-[1-9][0-9]{0,14})$/.test(value.key)
    )
      return { ...selected, operation: 'member_image', key: value.key, preview: value.preview };
    return;
  }
  if (
    value.operation === 'members' &&
    (value.view === 'local' || value.view === 'owner') &&
    cabinetPeriods.some((p) => p === value.period)
  ) {
    const query = {
      ...target,
      operation: 'members' as const,
      view: value.view as 'local' | 'owner',
      period: value.period as CabinetPeriod,
    };
    if ((value.section === 'movements' || value.section === 'messages') && count === 6)
      return { ...query, section: value.section };
    const directory = value.directory;
    if (
      directory !== undefined &&
      (!directory ||
        typeof directory !== 'object' ||
        Array.isArray(directory) ||
        Object.keys(directory).length !== 2 ||
        !('search' in directory) ||
        typeof directory.search !== 'string' ||
        directory.search.length > 100 ||
        !('form' in directory) ||
        typeof directory.form !== 'string' ||
        !['all', 'filled', 'empty', 'unknown'].includes(directory.form))
    )
      return;
    if (
      value.section === 'activity' &&
      memberSortFields.some((field) => field === value.sort) &&
      (value.direction === 'asc' || value.direction === 'desc') &&
      (value.limit === 10 || value.limit === 25 || value.limit === 50) &&
      typeof value.offset === 'number' &&
      Number.isSafeInteger(value.offset) &&
      value.offset >= 0 &&
      (value.asOf === undefined ||
        (typeof value.asOf === 'number' && Number.isSafeInteger(value.asOf) && value.asOf >= 0)) &&
      count === (value.asOf === undefined ? 10 : 11) + Number(directory !== undefined)
    ) {
      return {
        ...query,
        section: 'activity',
        ...(directory && {
          directory: directory as import('./cabinet-participants').MemberDirectory,
        }),
        sort: value.sort as MemberSort,
        direction: value.direction,
        limit: value.limit,
        offset: value.offset,
        ...(typeof value.asOf === 'number' && { asOf: value.asOf }),
      };
    }
    if (
      value.section === undefined &&
      (value.after === undefined || vkId(value.after)) &&
      Object.keys(value).every((key) =>
        ['operation', 'chatId', 'generation', 'view', 'period', 'after'].includes(key),
      )
    ) {
      return { ...query, ...(value.after !== undefined && { after: value.after }) };
    }
  }
  if (
    (value.operation === 'diagnostics' ||
      value.operation === 'settings' ||
      value.operation === 'budget') &&
    count === 3
  )
    return { ...target, operation: value.operation };
  if (value.operation === 'report' && count === 4 && cabinetPeriods.some((p) => p === value.period))
    return { ...target, operation: 'report', period: value.period as CabinetPeriod };
  if (typeof value.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,48}$/u.test(value.requestId))
    return;
  const command = { ...target, requestId: value.requestId };
  if (
    typeof value.revision === 'number' &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 0
  ) {
    const selected = { ...command, revision: value.revision };
    if (count === 5 && (value.operation === 'prepare_reset' || value.operation === 'continue_chat'))
      return { ...selected, operation: value.operation };
    if (
      count === 6 &&
      (value.operation === 'show_reset' ||
        value.operation === 'confirm_reset' ||
        value.operation === 'cancel_reset' ||
        value.operation === 'reset_status') &&
      typeof value.ticket === 'string' &&
      /^[0-9a-f-]{36}$/u.test(value.ticket)
    )
      return { ...selected, operation: value.operation, ticket: value.ticket };
  }
  if (
    value.operation === 'set_budget' &&
    ((count === 6 && value.expected === undefined) ||
      (count === 7 &&
        (value.expected === null ||
          (typeof value.expected === 'number' &&
            Number.isSafeInteger(value.expected) &&
            value.expected >= 0)))) &&
    (value.field === 'total' || value.field === 'initiative') &&
    (value.value === null ||
      (typeof value.value === 'number' && Number.isSafeInteger(value.value) && value.value >= 0))
  )
    return {
      ...command,
      operation: value.operation,
      field: value.field,
      value: value.value,
      ...(value.expected !== undefined && { expected: value.expected }),
    };
  if (value.operation === 'command_status' && count === 4)
    return { ...command, operation: value.operation };
  if (value.operation === 'set_chat_enabled' && count === 5 && typeof value.enabled === 'boolean')
    return { ...command, operation: value.operation, enabled: value.enabled };
  if (
    value.operation === 'set_chat_mode' &&
    count === 5 &&
    (value.mode === 'normal' || value.mode === 'active' || value.mode === 'silent')
  )
    return { ...command, operation: value.operation, mode: value.mode };
  return undefined;
}

export const pauseReasons: Record<ConnectionPauseReason, string> = {
  startup: 'На паузе после запуска бота.',
  observation_lost: 'Прервалось наблюдение за событиями VK. Непрерывность приёма не подтверждена.',
  first_seen: 'Подключение обнаружено впервые.',
  membership_signal: 'VK сообщил о возможной смене подключения сообщества.',
  verification_uncertain: 'Сверка не подтвердила состояние подключения.',
};
