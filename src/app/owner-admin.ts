import type { OwnerCommand } from '../contracts/owner-commands';
import type { UserId } from '../contracts/index';
import type { ServiceReply } from '../contracts/bot-service';
import type { OwnerOptions } from './owner-commands';
import { ownerCommandsStore, type OwnerRequestRow } from '../storage/owner-command-store';
import { adminRecoveryStore } from '../storage/admin-recovery-store';
import { lifecycleBackend } from '../storage/lifecycle-store';
import type { AdminRecoveryCommand } from '../core/admin-recovery/commands';
import { auditText } from './bot-admin-commands';

const adminNames = [
  'grant_admin',
  'remove_admin',
  'restore_admin_rights',
  'prepare_admin_revoke',
  'admin_audit',
  'missing_admins',
  'recover_admin',
  'retry_recovery',
] as const;
export type OwnerAdminCommand = Extract<OwnerCommand, { operation: (typeof adminNames)[number] }>;
export function isAdminCommand(request: OwnerCommand): request is OwnerAdminCommand {
  return adminNames.some((name) => name === request.operation);
}
const stale = { ok: false, error: 'stale_request' } as const;
export async function adminAction(
  options: OwnerOptions,
  row: OwnerRequestRow,
  subject: UserId,
  kind: 'grant' | 'remove' | 'restore' | 'revoke',
  expected?: { revision: number; reason: string },
): Promise<ServiceReply> {
  const { lifecycle, ownerId, storage, signal } = options;
  const store = ownerCommandsStore(storage);
  if (!row.chat_id || !row.generation) return stale;
  const chatId = row.chat_id;
  if (!options.group(chatId)) return { ok: false, error: 'chat_not_found' };
  const scope = lifecycle.admissionScope(chatId);
  if (scope.generation !== row.generation) return stale;
  const current = () => {
    const latest = store.get(ownerId, row.request_key);
    return (
      !signal.aborted &&
      latest?.state === row.state &&
      lifecycle.isAdmissionCurrent(scope) &&
      (!expected ||
        (row.expires_at !== null &&
          Date.now() < row.expires_at &&
          lifecycleBackend(storage).begin(chatId).expected.revision === expected.revision))
    );
  };
  if (!current()) return stale;
  const command =
    kind === 'revoke'
      ? { kind, userId: subject, reason: expected!.reason }
      : { kind, userId: subject };
  const result = await options.admin.ownerChange(
    scope,
    command,
    { sourceChatId: ownerId, origin: 'tui', messageId: row.id, timestamp: row.created_at },
    current,
    (text) => store.finish(row, { ok: true, value: { allowed: true, text } }),
  );
  if (!result) return stale;
  return { ok: true, value: result };
}
export async function adminAudit(
  options: OwnerOptions,
  row: OwnerRequestRow,
  subject: UserId,
): Promise<ServiceReply> {
  if (!row.chat_id || !options.group(row.chat_id)) return stale;
  const scope = options.lifecycle.admissionScope(row.chat_id);
  if (scope.generation !== row.generation) return stale;
  const ctx = options.authorization.context({ scope, userId: options.ownerId, kind: 'owner' });
  const first = await options.authorization.audit(ctx, subject);
  if (!first.allowed) return { ok: false, error: 'forbidden' };
  const fresh = await options.authorization.audit(ctx, subject);
  if (
    !fresh.allowed ||
    !options.lifecycle.isAdmissionCurrent(scope) ||
    JSON.stringify(first.value) !== JSON.stringify(fresh.value)
  )
    return stale;
  return { ok: true, value: { text: auditText(fresh.value) } };
}
export async function handleOwnerAdmin(
  options: OwnerOptions,
  request: OwnerAdminCommand,
  row?: OwnerRequestRow,
): Promise<ServiceReply> {
  const { ownerId, lifecycle, storage } = options;
  const store = ownerCommandsStore(storage);
  const recovery = adminRecoveryStore(storage);
  if (request.operation === 'missing_admins') {
    if (!options.authorization.checkInstallationOwner(ownerId, 'service.chats.read').allowed)
      return { ok: false, error: 'forbidden' };
    return {
      ok: true,
      value: { chats: recovery.list('vk', options.group).filter((x) => x.state !== 'available') },
    };
  }
  if (!row) return stale;
  if (request.operation === 'retry_recovery' || request.operation === 'recover_admin') {
    const command: AdminRecoveryCommand =
      request.operation === 'retry_recovery'
        ? { kind: 'retry', id: request.operationId }
        : {
            kind: 'recover',
            chatId: request.chatId,
            generation: request.generation,
            userId: request.userId,
          };
    let text: string | undefined;
    await options.recovery.handle(
      ownerId,
      command,
      row.id,
      () => !options.signal.aborted,
      'tui',
      async (message) => {
        text = message;
      },
    );
    const op =
      request.operation === 'recover_admin'
        ? recovery.command(ownerId, row.id, 'tui')
        : recovery.operation(ownerId, request.operationId);
    return store.finish(row, {
      ok: true,
      value: {
        text:
          text ??
          (op
            ? `Операция ${op.id}. Участник ${op.userId}, беседа ${op.chatId}@${op.generation}.`
            : 'Назначение не выполнено.'),
        operationId: op?.id ?? null,
        delivery: op?.state ?? null,
      },
    });
  }
  if (!options.group(request.chatId)) return { ok: false, error: 'chat_not_found' };
  if (request.operation === 'admin_audit' || request.operation === 'prepare_admin_revoke') {
    const scope = lifecycle.admissionScope(request.chatId);
    if (scope.generation !== request.generation) return stale;
    const revoke = request.operation === 'prepare_admin_revoke';
    const ctx = options.authorization.context({ scope, userId: ownerId, kind: 'owner' });
    if (
      !(
        await options.authorization.check(
          ctx,
          revoke ? 'admin.revoke' : 'admin.audit.read',
          request.userId,
        )
      ).allowed
    )
      return { ok: false, error: 'forbidden' };
    return store.atomic(() => {
      if (!lifecycle.isAdmissionCurrent(scope)) return stale;
      const revision = lifecycleBackend(storage).begin(request.chatId).expected.revision;
      return store.prepare(
        row,
        {
          kind: revoke ? 'confirm' : 'audit',
          needsReason: revoke,
          userId: request.userId,
          revision,
          title: revoke ? 'Отозвать защищённые права' : 'Аудит отзыва прав',
          target: `${scope.chatId}@${scope.generation} · ${request.userId}`,
          consequences: revoke
            ? 'Все локальные основания прав будут отозваны. Причина попадёт в закрытый аудит.'
            : 'Закрытая запись видна владельцу в терминале.',
        },
        null,
        null,
      );
    });
  }
  const kind = (
    { grant_admin: 'grant', remove_admin: 'remove', restore_admin_rights: 'restore' } as const
  )[request.operation];
  const result = await adminAction(options, row, request.userId, kind);
  return store.get(ownerId, row.request_key)?.state === 'working'
    ? store.finish(row, result)
    : result;
}
