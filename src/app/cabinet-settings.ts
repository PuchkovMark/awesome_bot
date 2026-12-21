import type { CabinetQuery, CabinetResult } from '../contracts/cabinet-bot';
import type { UserId } from '../contracts/identifiers';
import type { createOwnerCommands } from './owner-commands';
import type { Storage } from '../storage/types';
import { chatControlStore } from '../storage/chat-control-store';
import { lifecycleBackend } from '../storage/lifecycle-store';
import type { CommandExecution } from './cabinet-command-execution';

export async function cabinetSettings(
  storage: Storage,
  owner: UserId,
  query: Extract<
    CabinetQuery,
    {
      operation:
        'settings' | 'set_chat_enabled' | 'set_chat_mode' | 'continue_chat' | 'command_status';
    }
  >,
  group: boolean,
  execution?: CommandExecution,
  commands?: ReturnType<typeof createOwnerCommands>,
): Promise<CabinetResult> {
  const life = lifecycleBackend(storage);
  if (query.operation === 'command_status') {
    return execution?.status(owner, query) ?? { ok: false, error: 'unavailable' };
  }
  if (query.operation === 'settings') {
    const scope = life.current(query.chatId);
    if (scope.generation !== query.generation) return { ok: false, error: 'stale_request' };
    const current = chatControlStore(storage).read(scope);
    return { ok: true, value: { enabled: current.enabled, mode: group ? current.mode : null } };
  }
  if (!commands) return { ok: false, error: 'not_sent' };
  if (query.operation === 'set_chat_mode' && !group) return { ok: false, error: 'invalid_request' };
  const result = await commands({ ...query, requestId: 'web-' + query.requestId });
  if (!result.ok)
    return {
      ok: false,
      error:
        result.error === 'forbidden'
          ? 'forbidden'
          : result.error === 'invalid_request'
            ? 'invalid_request'
            : result.error === 'stale_request' || result.error === 'chat_not_found'
              ? 'stale_request'
              : 'outcome_unknown',
    };
  return { ok: true, value: { state: 'done' } };
}
