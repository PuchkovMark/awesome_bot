import type { ChatId, ConnectionScope } from '../contracts/index';

export type ChatKind = 'group' | 'private';

// В очередь и сообщения уходит только пара chatId и generation. При восстановлении
// подключения адаптер заново определяет вид диалога. Копия полей его не наследует.
const kinds = new WeakMap<ConnectionScope, ChatKind>();

export function createConnectionScope(
  chatId: ChatId,
  generation: number,
  kind: ChatKind | undefined,
) {
  const scope = Object.freeze({ chatId, generation }) as ConnectionScope;
  if (kind) kinds.set(scope, kind);
  return scope;
}

export function chatKind(scope: ConnectionScope) {
  return kinds.get(scope);
}
