import type { OperatorRequest } from './owner-operator';
import { parseOwnerCommand, type OwnerCommand } from './owner-commands';
import type { ChatId } from './identifiers';

/** Закрытый интерфейс установки. Личность вызывающего определяется доступом к сокету. */
export type BotServiceRequest =
  | OwnerCommand
  | { readonly operation: 'status' }
  | { readonly operation: 'restart'; readonly instance: string }
  | { readonly operation: 'force_restart'; readonly instance: string }
  | { readonly operation: 'owner_notices'; readonly cursor?: string; readonly limit?: number }
  | { readonly operation: 'list_chats'; readonly after?: ChatId; readonly limit?: number }
  | { readonly operation: 'paused_chats'; readonly after?: ChatId; readonly limit?: number }
  | { readonly operation: 'usage_overview'; readonly cursor?: string; readonly limit?: number }
  | { readonly operation: 'explain_reply'; readonly chatId: ChatId; readonly generation: number }
  | { readonly operation: 'chat_usage'; readonly chatId: ChatId; readonly generation: number };
export type VkServiceState = 'starting' | 'connected' | 'disconnected';
export interface ApplicationStatus {
  readonly state: 'starting' | 'running' | 'stopping';
  readonly vk: VkServiceState;
  readonly queue: { readonly queued: number; readonly running: number } | null;
}
export const serviceErrors = [
  'invalid_request',
  'unavailable',
  'busy',
  'forbidden',
  'chat_not_found',
  'stale_request',
] as const;
export type ServiceReply =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: (typeof serviceErrors)[number] };
export type ServiceHandler = (
  request: BotServiceRequest | OperatorRequest,
) => Promise<ServiceReply> | ServiceReply;
export const serviceSocket = '/run/awesome-bot-service/service.sock';
export function serviceRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function chatId(value: unknown): value is ChatId {
  return (
    typeof value === 'string' &&
    /^vk:[1-9][0-9]{0,15}$/u.test(value) &&
    Number.isSafeInteger(Number(value.slice(3)))
  );
}
function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
export function parseServiceRequest(value: unknown): BotServiceRequest | undefined {
  if (!serviceRecord(value)) return;
  const only = (...keys: string[]) =>
    Object.keys(value).every((key) => key === 'operation' || keys.includes(key));
  switch (value.operation) {
    default:
      return parseOwnerCommand(value);
    case 'restart':
    case 'force_restart':
      if (
        only('instance') &&
        typeof value.instance === 'string' &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(value.instance)
      )
        return { operation: value.operation, instance: value.instance };
      break;
    case 'status':
      if (only()) return { operation: 'status' };
      break;
    case 'paused_chats':
    case 'list_chats': {
      const { after, limit } = value;
      if (
        only('after', 'limit') &&
        (after === undefined || chatId(after)) &&
        (limit === undefined || (integer(limit) && limit <= 50))
      )
        return {
          operation: value.operation,
          ...(after !== undefined && { after }),
          ...(limit !== undefined && { limit }),
        };
      break;
    }
    case 'owner_notices': {
      const { cursor, limit } = value;
      if (
        only('cursor', 'limit') &&
        (cursor === undefined ||
          (typeof cursor === 'string' &&
            /^[0-9]{1,16}[/][1-9][0-9]{0,15}$/u.test(cursor) &&
            cursor.split('/').every((part) => Number.isSafeInteger(Number(part))))) &&
        (limit === undefined || (integer(limit) && limit <= 50))
      )
        return {
          operation: 'owner_notices',
          ...(cursor !== undefined && { cursor }),
          ...(limit !== undefined && { limit }),
        };
      break;
    }
    case 'usage_overview': {
      const { cursor, limit } = value;
      if (
        only('cursor', 'limit') &&
        (cursor === undefined ||
          (typeof cursor === 'string' && /^[a-f0-9-]{36}\/[1-9]\d{0,8}$/u.test(cursor))) &&
        (limit === undefined || (integer(limit) && limit <= 50))
      )
        return {
          operation: value.operation,
          ...(cursor !== undefined && { cursor }),
          ...(limit !== undefined && { limit }),
        };
      break;
    }
    case 'explain_reply':
    case 'chat_usage':
      if (only('chatId', 'generation') && chatId(value.chatId) && integer(value.generation))
        return { operation: value.operation, chatId: value.chatId, generation: value.generation };
      break;
  }
}
