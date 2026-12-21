import type { CabinetWatch, CabinetLiveSnapshot } from './cabinet-live';
import { memberSortFields } from './cabinet-participants';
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
export interface CabinetBalance {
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
  | CabinetSectionResult
  | { chat: MemberChat }
  | CabinetLiveSnapshot
  | MemberChatList
  | MemberReport
  | CabinetReport
  | CabinetBudget
  | ResetCard
  | CabinetChats
  | CabinetDiagnostics
  | CabinetSettings
  | CommandProgress;
export type CabinetQuery =
  | ({ operation: 'local_chat' } & CabinetTarget)
  | ({ operation: 'local_report'; section: ReportSection; period: CabinetPeriod } & CabinetTarget)
  | CabinetWatch
  | MemberQuery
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
  if (value.operation === 'watch') {
    if (
      (value.view !== 'owner' && value.view !== 'local') ||
      !Object.keys(value).every((key) =>
        ['operation', 'view', 'chatId', 'generation', 'cursor'].includes(key),
      ) ||
      (value.cursor !== undefined &&
        (typeof value.cursor !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(value.cursor)))
    )
      return;
    const base = {
      operation: 'watch' as const,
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
  const count = Object.keys(value).length;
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
      count === (value.asOf === undefined ? 10 : 11)
    ) {
      return {
        ...query,
        section: 'activity',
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
    count === 6 &&
    (value.field === 'total' || value.field === 'initiative') &&
    (value.value === null ||
      (typeof value.value === 'number' && Number.isSafeInteger(value.value) && value.value >= 0))
  )
    return { ...command, operation: value.operation, field: value.field, value: value.value };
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
