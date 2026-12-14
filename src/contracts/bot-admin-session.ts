import { serviceRecord } from './bot-service';

/** Соединение с владельцем в отдельном томе. Команды не входят в каталог vkbot. */
export const botAdminSocket = '/run/awesome-bot-admin/control.sock';
export const botAdminGroup = 20178;
export type AdminControl =
  | { readonly operation: 'status' }
  | { readonly operation: 'start' }
  | { readonly operation: 'stop' | 'restart' | 'force_restart'; readonly instance: string };
export type AdminRequest =
  | AdminControl
  | { readonly operation: 'open' }
  | { readonly operation: 'logs' }
  | { readonly operation: 'terminal' }
  | { readonly operation: 'close' };

export function parseAdminRequest(value: unknown, nonce: string): AdminRequest | undefined {
  if (!serviceRecord(value) || value.nonce !== nonce) return;
  const { operation, instance } = value;
  switch (operation) {
    case 'open':
    case 'status':
    case 'logs':
    case 'terminal':
    case 'start':
    case 'close':
      if (Object.keys(value).length === 2) return { operation };
      break;
    case 'stop':
    case 'restart':
    case 'force_restart':
      if (
        Object.keys(value).length === 3 &&
        typeof instance === 'string' &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(instance)
      )
        return { operation, instance };
  }
}
