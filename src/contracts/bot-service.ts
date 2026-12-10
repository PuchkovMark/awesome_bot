/** Закрытый интерфейс установки. Личность вызывающего определяется доступом к сокету. */
export type BotServiceRequest = { readonly operation: 'status' };
export type VkServiceState = 'starting' | 'connected' | 'disconnected';
export interface ApplicationStatus {
  readonly state: 'starting' | 'running' | 'stopping';
  readonly vk: VkServiceState;
  readonly queue: { readonly queued: number; readonly running: number } | null;
}
export type ServiceReply =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: 'invalid_request' | 'unavailable' | 'busy' };
export type ServiceHandler = (request: BotServiceRequest) => Promise<ServiceReply> | ServiceReply;
export const serviceSocket = '/run/awesome-bot-service/service.sock';
export function serviceRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
export function parseServiceRequest(value: unknown): BotServiceRequest | undefined {
  if (!serviceRecord(value)) return;
  if (value.operation === 'status' && Object.keys(value).length === 1)
    return { operation: 'status' };
}
