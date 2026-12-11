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
export type CabinetQuery = { operation: 'chats'; after?: ChatId };
export type CabinetResult =
  | { ok: true; value: CabinetChats }
  | { ok: false; error: 'invalid_request' | 'forbidden' | 'unavailable' };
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
  return undefined;
}

export const pauseReasons: Record<ConnectionPauseReason, string> = {
  startup: 'На паузе после запуска бота.',
  observation_lost: 'Прервалось наблюдение за событиями VK. Непрерывность приёма не подтверждена.',
  first_seen: 'Подключение обнаружено впервые.',
  membership_signal: 'VK сообщил о возможной смене подключения сообщества.',
  verification_uncertain: 'Сверка не подтвердила состояние подключения.',
};
