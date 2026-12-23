import type { ChatId, ConnectionScope, UserId } from '../../contracts/index';
import { adminRecoveryStore, type RecoveryOperation } from '../../storage/admin-recovery-store';
import type { Storage } from '../../storage/index';
import type { createAuthorizationService } from '../authorization/service';
import type { createLifecycleService } from '../lifecycle/service';
import type { AdminRecoveryCommand } from './commands';

type OperationGuard = { readonly signal: AbortSignal; readonly isCurrent: () => boolean };
interface OwnerDelivery {
  reply(text: string, guard: OperationGuard): Promise<void>;
  publish(
    text: string,
    sendId: number,
    receivedId: (messageId: string) => void,
    guard: OperationGuard,
  ): Promise<'delivered' | 'failed' | 'unknown'>;
  confirm(
    text: string,
    receipt: string,
    since: number,
    guard: OperationGuard,
    sendId?: number,
  ): Promise<boolean>;
}

export function createAdminRecoveryService(options: {
  readonly storage: Storage;
  readonly authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  readonly lifecycle: ReturnType<typeof createLifecycleService>;
  readonly ownerId: UserId;
  readonly platform: string;
  readonly group: (chatId: ChatId) => boolean;
  readonly signal: AbortSignal;
  readonly delivery: OwnerDelivery;
  readonly terminalReceipt?: (row: RecoveryOperation) => void;
  readonly hasMember: (
    scope: ConnectionScope,
    userId: UserId,
    guard: OperationGuard,
  ) => Promise<boolean>;
}) {
  const { ownerId, lifecycle, authorization, delivery, signal } = options;
  const store = adminRecoveryStore(options.storage);

  async function deliver(
    scope: ConnectionScope,
    row: RecoveryOperation,
    guard: OperationGuard,
    retryCommandId?: number,
    source: 'vk' | 'tui' = 'vk',
  ) {
    if (!guard.isCurrent()) return;
    if (store.source(ownerId, row.id) === 'tui') {
      if (row.state !== 'delivered') options.terminalReceipt?.(row);
      return;
    }
    const claim = store.claim(scope, ownerId, row.id, Date.now(), retryCommandId, source);
    if (!claim) return;
    const verb =
      claim.result === 'granted' ? 'назначен администратором бота' : 'уже имел явное назначение';
    const text = `Операция ${claim.id}. Участник ${claim.userId} ${verb} в беседе ${claim.chatId}@${claim.generation}.`;
    let outcome: 'delivered' | 'failed' | 'unknown';
    try {
      const confirmed =
        retryCommandId !== undefined &&
        claim.receipt !== null &&
        claim.attemptedAt !== null &&
        (await delivery.confirm(text, claim.receipt, claim.attemptedAt, guard, claim.sendId));
      outcome = confirmed
        ? 'delivered'
        : await delivery.publish(
            text,
            claim.sendId,
            (receipt) => {
              if (guard.isCurrent()) store.recordReceipt(scope, claim, receipt);
            },
            guard,
          );
    } catch {
      outcome = 'unknown';
    }
    if (lifecycle.isAdmissionCurrent(scope)) {
      store.finish(
        scope,
        claim,
        outcome === 'delivered' ? null : outcome === 'failed' ? 'unavailable' : 'unconfirmed',
      );
    }
  }

  function groupScope(chatId: ChatId, generation: number, pinned: boolean) {
    if (!options.group(chatId)) return undefined;
    try {
      const scope = pinned ? lifecycle.admissionScope(chatId) : lifecycle.current(chatId);
      return scope.generation === generation ? scope : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    async handle(
      sender: UserId,
      command: AdminRecoveryCommand,
      commandId: number,
      current: () => boolean,
      source: 'vk' | 'tui' = 'vk',
      reply: OwnerDelivery['reply'] = delivery.reply,
    ) {
      const guard = { signal, isCurrent: () => !signal.aborted && current() };
      if (sender !== ownerId || !guard.isCurrent()) return;
      if (command.kind === 'invalid') {
        await reply('Проверь формат служебной команды.', guard);
        return;
      }
      if (command.kind === 'list') {
        const rows = store.list(options.platform, options.group);
        const missing = rows
          .filter((row) => row.state === 'missing')
          .map((row) => `${row.chatId}@${row.generation}`);
        const unknown = rows
          .filter((row) => row.state === 'unknown')
          .map((row) => `${row.chatId}@${row.generation}`);
        const lines = [
          missing.length
            ? ['Беседы без доступных администраторов бота', ...missing].join('\n')
            : 'Бесед с подтверждённым отсутствием администраторов бота нет.',
        ];
        if (unknown.length)
          lines.push(['Присутствие администраторов не подтверждено', ...unknown].join('\n'));
        await reply(lines.join('\n\n'), guard);
        return;
      }
      if (command.kind === 'retry') {
        const row = store.operation(ownerId, command.id);
        const scope = row && groupScope(row.chatId, row.generation, false);
        if (!scope || !row) {
          await reply('Действующая операция с таким номером не найдена.', guard);
          return;
        }
        if (row.state === 'delivered') {
          await reply(`Доставка по операции ${row.id} уже подтверждена.`, guard);
          return;
        }
        await deliver(
          scope,
          row,
          { signal, isCurrent: () => guard.isCurrent() && lifecycle.isAdmissionCurrent(scope) },
          commandId,
          source,
        );
        return;
      }
      const observed = groupScope(command.chatId, command.generation, true);
      const scope = groupScope(command.chatId, command.generation, false);
      if (!observed || !scope) {
        await reply(
          'Беседа или поколение недоступны. Проверь список и состояние подключения.',
          guard,
        );
        return;
      }
      const previous = store.command(ownerId, commandId, source);
      if (previous) {
        if (source === 'tui' && previous.state !== 'delivered') options.terminalReceipt?.(previous);
        return;
      }
      const checking = {
        signal,
        isCurrent: () => guard.isCurrent() && lifecycle.isAdmissionCurrent(observed),
      };
      if (!(await options.hasMember(observed, command.userId, checking)) || !checking.isCurrent()) {
        await reply('Не удалось подтвердить участие человека в указанной беседе.', guard);
        return;
      }
      const membership = await authorization.confirmMembership(observed, command.userId);
      const context = authorization.context({ kind: 'owner', scope, userId: sender });
      const result = await authorization.recoverAdmin(
        context,
        command.userId,
        commandId,
        membership,
        checking.isCurrent,
        source,
      );
      if (!result.allowed) {
        await reply(
          result.code === 'revoked'
            ? 'Для участника действует отзыв владельца.'
            : 'Назначение отклонено. Проверь состояние подключения и повтори команду.',
          guard,
        );
        return;
      }
      if (result.value.created)
        await deliver(scope, result.value.operation, {
          signal,
          isCurrent: () => guard.isCurrent() && lifecycle.isAdmissionCurrent(scope),
        });
    },
  };
}
