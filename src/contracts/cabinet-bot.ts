import type { ChatId, UserId } from './identifiers';
import type { ConnectionPauseReason } from './lifecycle';

export const cabinetSocket = '/run/awesome-cabinet-bot/cabinet.sock';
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
export interface CommandProgress {
  state: 'absent' | 'working' | 'done';
}
export type CabinetChange = CabinetTarget & { requestId: string } & (
    | { operation: 'set_chat_enabled'; enabled: boolean }
    | { operation: 'set_chat_mode'; mode: NonNullable<CabinetChat['mode']> }
  );
export type CabinetValue = CabinetChats | CabinetDiagnostics | CabinetSettings | CommandProgress;
export type CabinetQuery =
  | { operation: 'chats'; after?: ChatId }
  | ({ operation: 'diagnostics' } & CabinetTarget)
  | ({ operation: 'settings' } & CabinetTarget)
  | CabinetChange
  | ({ operation: 'command_status'; requestId: string } & CabinetTarget);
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
export type CabinetCall = (actor: UserId, query: CabinetQuery) => Promise<CabinetResult>;

export function vkId(input: unknown): input is ChatId {
  return (
    typeof input === 'string' &&
    /^vk:[1-9][0-9]{0,15}$/u.test(input) &&
    Number.isSafeInteger(Number(input.slice(3)))
  );
}
export function cabinetQuery(value: Record<string, unknown>): CabinetQuery | undefined {
  if (
    value.operation === 'chats' &&
    Object.keys(value).every((k) => k === 'operation' || k === 'after') &&
    (value.after === undefined || vkId(value.after))
  ) {
    return value.after === undefined
      ? { operation: 'chats' }
      : { operation: 'chats', after: value.after };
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
  if ((value.operation === 'diagnostics' || value.operation === 'settings') && count === 3)
    return { ...target, operation: value.operation };
  if (typeof value.requestId !== 'string' || !/^[A-Za-z0-9_-]{1,48}$/u.test(value.requestId))
    return;
  const command = { ...target, requestId: value.requestId };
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
