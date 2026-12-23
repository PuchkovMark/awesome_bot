import type { ServiceReply } from '../contracts/bot-service';
import type { CabinetResult } from '../contracts/cabinet-bot';
import type { ConnectionScope, UserId } from '../contracts/index';
import { StorageError, type Storage } from '../storage/index';
import {
  ownerCommandsStore,
  ownerOutcome,
  type OwnerRequestRow,
} from '../storage/owner-command-store';
import { lifecycleBackend } from '../storage/lifecycle-store';

export type CommandExecution = ReturnType<typeof commandExecution>;

export function commandExecution(storage: Storage, ownsQueue: () => boolean) {
  const store = ownerCommandsStore(storage);
  const running = new Map<number, Promise<ServiceReply>>();
  const requireOwnership = () => {
    if (!ownsQueue()) throw new StorageError('queue_lost_ownership');
  };
  return {
    requireOwnership,
    // До присоединения store.claim уже проверил отпечаток запроса.
    run(row: OwnerRequestRow, execute: () => Promise<ServiceReply>) {
      const prior = running.get(row.id);
      if (prior) return prior;
      const work = Promise.resolve()
        .then(execute)
        .finally(() => running.delete(row.id));
      running.set(row.id, work);
      return work;
    },
    finish(row: OwnerRequestRow, reply: ServiceReply) {
      if (!row.request_key.startsWith('web-')) return store.finish(row, reply);
      // Вложенная транзакция использует то же соединение, что и само изменение.
      // При потере очереди исключение откатывает и изменение, и квитанцию.
      return store.atomic(() => {
        requireOwnership();
        return store.finish(row, reply);
      });
    },
    status(
      owner: UserId,
      query: Pick<ConnectionScope, 'chatId' | 'generation'> & { requestId: string },
    ): CabinetResult {
      return store.atomic((): CabinetResult => {
        requireOwnership();
        if (lifecycleBackend(storage).begin(query.chatId).expected.generation !== query.generation)
          return { ok: false, error: 'stale_request' };
        const row = store.get(owner, 'web-' + query.requestId);
        if (!row) return { ok: true, value: { state: 'absent' } };
        if (
          row.chat_id !== query.chatId ||
          row.generation !== query.generation ||
          !['set_chat_enabled', 'set_chat_mode', 'continue_chat', 'set_budget'].includes(
            row.operation,
          )
        )
          return { ok: false, error: 'invalid_request' };
        if (row.state === 'working')
          return { ok: true, value: { state: running.has(row.id) ? 'working' : 'interrupted' } };
        const result = ownerOutcome(row);
        if (!result.ok || row.state !== 'done' || !row.result)
          return {
            ok: false,
            error: !result.ok && result.error === 'forbidden' ? 'forbidden' : 'stale_request',
          };
        return { ok: true, value: { state: 'done' } };
      });
    },
  };
}
