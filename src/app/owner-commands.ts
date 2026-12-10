import { isPrivacyCommand, handleOwnerPrivacy, type OwnerPrivacyCommand } from './owner-privacy';
import { isAdminCommand, handleOwnerAdmin, type OwnerAdminCommand } from './owner-admin';
import type { ChatId, ConnectionScope, UserId } from '../contracts/index';
import type { OwnerCommand } from '../contracts/owner-commands';
import type { ServiceReply } from '../contracts/bot-service';
import type { createAuthorizationService } from '../core/authorization/service';
import type { createLifecycleService } from '../core/lifecycle/service';
import type { ChatControlCommand } from '../core/chat-control/commands';
import type { ChatControlResult } from '../core/chat-control/service';
import { StorageError, type Storage } from '../storage/index';
import {
  ownerCommandsStore,
  ownerOutcome,
  type OwnerRequestRow,
} from '../storage/owner-command-store';

export interface OwnerOptions {
  wakeHistory: () => void;
  admin: ReturnType<typeof import('./bot-admin-commands').createBotAdminCommands>;
  recovery: ReturnType<typeof import('../core/admin-recovery/service').createAdminRecoveryService>;
  storage: Storage;
  ownerId: UserId;
  group: (id: ChatId) => boolean;
  signal: AbortSignal;
  lifecycle: ReturnType<typeof createLifecycleService>;
  authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  formatControl: (
    scope: ConnectionScope,
    command: ChatControlCommand,
    result: ChatControlResult,
  ) => string | undefined;
}
const success = (value: unknown): ServiceReply => ({ ok: true, value });
const stale = { ok: false, error: 'stale_request' } as const;
function control(
  request: Exclude<
    OwnerCommand,
    | OwnerPrivacyCommand
    | OwnerAdminCommand
    | { operation: 'continue_chat' | 'prepare_chat_reset' | 'owner_request_status' }
  >,
): ChatControlCommand {
  switch (request.operation) {
    case 'chat_settings':
      return { kind: 'settings' };
    case 'chat_setting_help':
      return {
        kind: (
          {
            mode: 'modeHelp',
            quiet: 'quietHelp',
            greeting: 'greetingHelp',
            invitation: 'invitationHelp',
            extend: 'extendHelp',
          } as const
        )[request.topic],
      };
    case 'set_chat_enabled':
      return { kind: request.enabled ? 'on' : 'off' };
    case 'set_chat_mode':
      return { kind: 'mode', mode: request.mode };
    case 'set_greeting':
      return { kind: 'greeting', enabled: request.enabled };
    case 'set_invitation':
      return { kind: 'invitation', enabled: request.enabled };
    case 'extend_pause':
      return { kind: 'extend', minutes: request.minutes };
    case 'disable_initiative':
      return { kind: 'disableAutonomous' };
    case 'set_quiet_hours': {
      if (request.interval === 'off') return { kind: 'quietHours', hours: null };
      const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
      return {
        kind: 'quietHours',
        hours: {
          start: minutes(request.interval.slice(0, 5)),
          end: minutes(request.interval.slice(6)),
        },
      };
    }
  }
}
export function createOwnerCommands(options: OwnerOptions) {
  const { storage, ownerId, lifecycle, authorization, signal } = options;
  const store = ownerCommandsStore(storage);
  const running = new Map<number, Promise<ServiceReply>>();
  async function execute(request: OwnerCommand, row?: OwnerRequestRow): Promise<ServiceReply> {
    if (isPrivacyCommand(request)) return handleOwnerPrivacy(options, request, row);
    if (isAdminCommand(request)) return handleOwnerAdmin(options, request, row);
    if (request.operation === 'owner_request_status') {
      store.expire(ownerId);
      const found = store.get(ownerId, request.key);
      return found ? ownerOutcome(found) : stale;
    }
    if (request.operation === 'prepare_chat_reset') {
      if (!row) return stale;
      return store.atomic(() => {
        const reset = lifecycle.requestPausedReset(request, ownerId, -row.id);
        return store.prepare(
          row,
          {
            title: 'Начать беседу заново',
            target: (reset.title ?? '') + ' ' + request.chatId + '@' + request.generation,
            consequences:
              'Будут удалены история, профили и настройки прежнего подключения. При отмене беседа останется на паузе.',
            revision: request.revision,
          },
          reset.code,
          null,
        );
      });
    }
    if (request.operation === 'continue_chat' && row) {
      const reply = success({
        text: `Беседа ${request.chatId} продолжена. История и настройки сохранены.`,
      });
      lifecycle.decidePaused(request, ownerId, 'continue', () => store.finish(row, reply));
      return reply;
    }
    if (request.operation === 'continue_chat') return stale;
    if (!options.group(request.chatId) && request.operation !== 'set_chat_enabled')
      return { ok: false, error: 'chat_not_found' };
    const event = row
      ? {
          sourceChatId: ownerId,
          messageId: row.id,
          timestamp: row.created_at,
          origin: 'tui' as const,
        }
      : undefined;
    if (request.operation === 'set_chat_enabled' && row && event) {
      const paused = store.atomic(() => {
        const enabled = lifecycle.setPausedEnabled(request, ownerId, request.enabled, event);
        return enabled === undefined
          ? undefined
          : store.finish(row, success({ text: enabled ? 'Бот включён.' : 'Бот выключен.' }));
      });
      if (paused) return paused;
    }
    const scope = lifecycle.admissionScope(request.chatId);
    if (scope.generation !== request.generation) return stale;
    const ctx = authorization.context({ scope, userId: ownerId, kind: 'owner' });
    const current = () => !signal.aborted && lifecycle.isAdmissionCurrent(scope);
    const command = control(request);
    const formatted = (result: ChatControlResult) =>
      success({ text: options.formatControl(scope, command, result) });
    const result = await authorization.controlChat(
      ctx,
      command,
      current,
      event,
      row ? (r) => store.finish(row, formatted(r)) : undefined,
    );
    if (!result.allowed) return { ok: false, error: 'forbidden' };
    return row ? ownerOutcome(store.get(ownerId, row.request_key)!) : formatted(result.value);
  }
  async function checked(request: OwnerCommand, row?: OwnerRequestRow): Promise<ServiceReply> {
    try {
      const result = await execute(request, row);
      if (row && !result.ok && store.get(ownerId, row.request_key)?.state === 'working')
        return store.finish(row, result);
      return result;
    } catch (error) {
      if (
        error instanceof StorageError &&
        ['stale_scope', 'uncertain_connection'].includes(error.code)
      ) {
        if (row && store.get(ownerId, row.request_key)?.state === 'working')
          return store.finish(row, stale);
        return stale;
      }
      throw error;
    }
  }
  return async (request: OwnerCommand): Promise<ServiceReply> => {
    if (signal.aborted) return { ok: false, error: 'unavailable' };
    if (!('requestId' in request)) return checked(request);
    store.expire(ownerId);
    const row = store.claim(ownerId, request);
    if (!row) return { ok: false, error: 'invalid_request' };
    if (row.state !== 'working') return ownerOutcome(row);
    const prior = running.get(row.id);
    if (prior) return prior;
    const work = checked(request, row).finally(() => running.delete(row.id));
    running.set(row.id, work);
    return work;
  };
}
