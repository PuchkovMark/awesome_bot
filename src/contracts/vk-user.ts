import type { UserId } from './identifiers';

// Диапазон peer_id определяет маршрут диалога. У ID человека такого порога нет.
export function vkUserNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export function vkUserLocalId(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value.startsWith('vk:')) return;
  const id = vkUserNumber(Number(value.slice(3)));
  return id !== undefined && value === `vk:${id}` ? id : undefined;
}

export function isVkUserId(value: unknown): value is UserId {
  return vkUserLocalId(value) !== undefined;
}
