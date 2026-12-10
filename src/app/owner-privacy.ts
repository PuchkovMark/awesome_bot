import { createHash } from 'node:crypto';
import type { OwnerCommand } from '../contracts/owner-commands';
import type { ServiceReply } from '../contracts/bot-service';
import type { OwnerOptions } from './owner-commands';
import { registerOwnerNotice } from './personal-data';
import { historyClearStore } from '../storage/history-retention-store';
import { disclosureStore } from '../storage/chat-disclosure-store';
import { ownerCommandsStore, type OwnerRequestRow } from '../storage/owner-command-store';
import { personalDataStore } from '../storage/personal-data-store';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { StorageError } from '../storage/errors';
const names = [
  'prepare_history_clear',
  'personal_export',
  'disable_profile',
  'prepare_personal_deletion',
  'deletion_status',
  'report_mention',
  'disputed_records',
  'resolve_dispute',
  'update_notice',
] as const;
export type OwnerPrivacyCommand = Extract<OwnerCommand, { operation: (typeof names)[number] }>;
export function isPrivacyCommand(request: OwnerCommand): request is OwnerPrivacyCommand {
  return names.some((n) => n === request.operation);
}
const stale = { ok: false, error: 'stale_request' } as const;
const forbidden = { ok: false, error: 'forbidden' } as const;
const source = (owner: OwnerOptions['ownerId']) => ({
  initiator: owner,
  origin: 'tui:owner' as const,
  owner: true,
});

export async function handleOwnerPrivacy(
  options: OwnerOptions,
  request: OwnerPrivacyCommand,
  row?: OwnerRequestRow,
): Promise<ServiceReply> {
  const { storage, ownerId, lifecycle, authorization, signal } = options;
  const store = ownerCommandsStore(storage);
  if (request.operation === 'update_notice' && row) {
    const disclosure = disclosureStore(storage);
    const version = disclosure.latest();
    if (!version) return stale;
    const expected = store.bindReference(row, String(version.version));
    let scope;
    try {
      scope = lifecycle.admissionScope(ownerId);
    } catch (error) {
      if (!(error instanceof StorageError && error.code === 'stale_scope')) throw error;
      if (!(await lifecycle.verify(ownerId)).scope) return stale;
      scope = lifecycle.admissionScope(ownerId);
    }
    await storage.chats.create(scope, {
      createdAt: Date.now(),
      responseMode: 'normal',
      enabled: true,
    });
    const ctx = authorization.context({ scope, userId: ownerId, kind: 'owner' });
    if (!(await authorization.check(ctx, 'consent.edit')).allowed) return forbidden;
    return store.atomic(() => {
      if (
        signal.aborted ||
        !lifecycle.isAdmissionCurrent(scope) ||
        String(disclosure.latest()?.version) !== expected
      )
        return store.finish(row, stale);
      const next = registerOwnerNotice(storage, version, request.text);
      return store.finish(row, {
        ok: true,
        value: { version: next, text: 'Сохранена версия уведомления ' + next },
      });
    });
  }
  if (request.operation === 'update_notice') return stale;
  const group = options.group(request.chatId);
  if (!group && request.chatId !== ownerId) return forbidden;
  const scope = lifecycle.admissionScope(request.chatId);
  if (scope.generation !== request.generation) return stale;
  const target = scope.chatId + '@' + scope.generation;
  const revision = lifecycleBackend(storage).begin(scope.chatId).expected.revision;
  if (request.operation === 'prepare_history_clear' && row) {
    if (!group) return forbidden;
    const ctx = authorization.context({ scope, userId: ownerId, kind: 'owner' });
    const result = await authorization.clearHistory(
      ctx,
      () => !signal.aborted && lifecycle.isAdmissionCurrent(scope),
      () => {
        const warning = historyClearStore(storage).request(
          scope,
          source(ownerId),
          String(row.id),
          Date.now(),
          false,
        );
        if (!warning || warning.state !== 'pending') return stale;
        return store.prepare(
          row,
          {
            title: 'Очистить локальную историю',
            target,
            revision,
            consequences: `Сообщений к очистке: ${warning.count}. Новые сообщения и переписка в VK сохранятся.`,
          },
          warning.code,
          warning.expiresAt,
        );
      },
    );
    return result.allowed ? result.value : forbidden;
  }
  const privacy = personalDataStore(storage);
  if (request.operation === 'disputed_records')
    return { ok: true, value: { messages: privacy.disputed(scope).map((r) => r.messageId) } };
  if (request.operation === 'resolve_dispute' && row)
    return store.atomic(() => {
      const done = privacy.resolveDisputed(scope, String(request.messageId), request.decision);
      return store.finish(row, {
        ok: true,
        value: { text: done ? 'Решение сохранено.' : 'Запись не найдена.' },
      });
    });
  if (!privacy.hasData(scope, ownerId)) return forbidden;
  if (request.operation === 'deletion_status')
    return { ok: true, value: { text: privacy.status(scope, ownerId, Date.now()) } };
  if (!row) return stale;
  return store.atomic(() => {
    const now = Date.now();
    const event = 'tui/' + row.id;
    switch (request.operation) {
      case 'report_mention':
        privacy.reportMessage(scope, ownerId, String(request.messageId), row.id, 'tui');
        return store.finish(row, {
          ok: true,
          value: { text: 'Запрос по указанному сообщению обработан.' },
        });
      case 'disable_profile': {
        const until = privacy.disable(scope, ownerId, now);
        return store.finish(row, {
          ok: true,
          value: {
            text: `Профилирование в ${scope.chatId} отключено. Личная выгрузка профиля доступна до ${new Date(until).toISOString()}.`,
          },
        });
      }
      case 'prepare_personal_deletion': {
        const warning = privacy.requestDeletion(scope, ownerId, event, now);
        return store.prepare(
          row,
          {
            title: 'Удалить мои данные',
            target: `${warning.title ?? ''} ${target} · ${ownerId}`,
            revision,
            consequences:
              'Анкета и остальные ваши данные в выбранном диалоге будут скрыты. Удаление продолжится в фоне.',
          },
          warning.code,
          warning.requestedAt + 900000,
        );
      }
      case 'personal_export': {
        if (!privacy.beginExport(scope, ownerId, event)) return store.finish(row, stale);
        const snapshot = readOwnerExport(options, row);
        try {
          return store.prepare(
            row,
            {
              kind: 'export',
              title: 'Личная выгрузка',
              target,
              consequences: 'Файл получит владелец в личном каталоге SSH.',
            },
            snapshot.hash,
            now + 900000,
          );
        } finally {
          snapshot.data.fill(0);
        }
      }
      default:
        return stale;
    }
  });
}
export async function applyPrivacyDecision(
  options: OwnerOptions,
  row: OwnerRequestRow,
): Promise<ServiceReply> {
  const { ownerId, storage, lifecycle } = options;
  if (!row.chat_id || !row.reference) return stale;
  const scope = lifecycle.admissionScope(row.chat_id);
  if (scope.generation !== row.generation) return stale;
  const store = ownerCommandsStore(storage);
  const reply = { ok: true, value: { state: 'confirmed', chatId: scope.chatId } } as const;
  const current = () => {
    const fresh = store.get(ownerId, row.request_key);
    return (
      !options.signal.aborted &&
      fresh?.state === 'shown' &&
      fresh.expires_at !== null &&
      Date.now() < fresh.expires_at &&
      lifecycle.isAdmissionCurrent(scope)
    );
  };
  if (row.operation === 'prepare_history_clear') {
    const ctx = options.authorization.context({ scope, kind: 'owner', userId: ownerId });
    const result = await options.authorization.clearHistory(ctx, current, () => {
      if (!historyClearStore(storage).confirm(scope, source(ownerId), row.reference!, Date.now()))
        return store.finish(row, stale);
      return store.finish(row, reply);
    });
    if (result.allowed && result.value.ok) options.wakeHistory();
    return result.allowed ? result.value : forbidden;
  }
  return store.atomic(() => {
    if (!current()) return stale;
    const privacy = personalDataStore(storage);
    if (
      !privacy.hasData(scope, ownerId) ||
      !privacy.confirmDeletion(scope, ownerId, row.reference!, Date.now(), 'tui')
    )
      return store.finish(row, stale);
    return store.finish(row, reply);
  });
}
export function readOwnerExport(options: OwnerOptions, row: OwnerRequestRow) {
  if (!row.chat_id) throw new StorageError('stale_scope');
  const scope = options.lifecycle.admissionScope(row.chat_id);
  if (scope.generation !== row.generation) throw new StorageError('stale_scope');
  const privacy = personalDataStore(options.storage);
  const snapshot = privacy.export(scope, options.ownerId, Date.now());
  const data = Buffer.from(
    JSON.stringify({ ...snapshot, generatedAt: new Date(row.created_at).toISOString() }, null, 2),
  );
  return { data, hash: createHash('sha256').update(data).digest('hex'), scope };
}
