import { parseServiceRequest, serviceRecord, type ServiceHandler } from '../contracts/bot-service';

import { disclosureStore } from '../storage/chat-disclosure-store';
import type { ChatId, UserId } from '../contracts/index';
import type { BotServiceRequest, ServiceReply } from '../contracts/bot-service';
import type { createAuthorizationService, createTokenBudgetAdministration } from '../core/index';
import type { Storage } from '../storage/index';
import { lifecycleBackend } from '../storage/lifecycle-store';

type ReadRequest = Exclude<
  BotServiceRequest,
  { operation: 'status' | 'restart' | 'force_restart' }
>;
export function createServiceReads(options: {
  readonly storage: Storage;
  readonly retentionDays: number;
  readonly authorization: Awaited<ReturnType<typeof createAuthorizationService>>;
  readonly budget: ReturnType<typeof createTokenBudgetAdministration>;
  readonly ownerId: UserId;
  readonly group: (chatId: ChatId) => boolean;
}) {
  return (request: ReadRequest): ServiceReply => {
    if (request.operation === 'owner_notices') {
      if (
        !options.authorization.checkInstallationOwner(options.ownerId, 'service.notices.read')
          .allowed
      )
        return { ok: false, error: 'forbidden' };
      return {
        ok: true,
        value: disclosureStore(options.storage).ownerNotices(
          Date.now(),
          options.retentionDays,
          request.cursor,
          request.limit ?? 25,
        ),
      };
    }
    if (request.operation === 'list_chats') {
      if (
        !options.authorization.checkInstallationOwner(options.ownerId, 'service.chats.read').allowed
      )
        return { ok: false, error: 'forbidden' };
      const limit = request.limit ?? 25;
      const rows = lifecycleBackend(options.storage).ownerConnections(
        'vk',
        options.group,
        request.after ?? '',
        limit + 1,
      );
      return {
        ok: true,
        value: {
          chats: rows.slice(0, limit),
          next: rows.length > limit ? rows[limit - 1]!.chatId : null,
        },
      };
    }
    if (!options.group(request.chatId)) return { ok: false, error: 'chat_not_found' };
    const overview = options.budget.overview(options.ownerId);
    if (!overview.allowed) return { ok: false, error: 'forbidden' };
    const row = overview.value.chats.find(
      (chat) => chat.chatId === request.chatId && chat.generation === request.generation,
    );
    if (!row) return { ok: false, error: 'chat_not_found' };
    // За пределами точности JSON передаём счётчик десятичной строкой.
    const budgets = JSON.parse(
      JSON.stringify(
        {
          total: row.total,
          summary: row.summary,
          initiative: row.initiative,
          profileUpdate: row.profileUpdate,
        },
        (_, value) =>
          typeof value === 'bigint'
            ? value <= Number.MAX_SAFE_INTEGER
              ? Number(value)
              : value.toString()
            : value,
      ),
    );
    return {
      ok: true,
      value: {
        chatId: row.chatId,
        generation: row.generation,
        from: new Date(row.period.from).toISOString(),
        through: new Date(row.period.through).toISOString(),
        budgets,
      },
    };
  };
}

/** Только для приватного IPC, созданного родительским супервизором. */
export function bindProcessService(handle: ServiceHandler) {
  async function receive(message: unknown) {
    if (!serviceRecord(message) || typeof message.id !== 'string' || message.id.length > 64) return;
    const request = parseServiceRequest(message.request);
    if (!request) return;
    const reply = await Promise.resolve()
      .then(() => handle(request))
      .catch(() => ({ ok: false, error: 'unavailable' }));
    if (process.connected) process.send?.({ id: message.id, reply }, () => {});
  }
  process.on('message', receive);
  return () => {
    process.off('message', receive);
  };
}
