import type { OperatorRequest } from '../contracts/owner-operator';
import type { ServiceReply } from '../contracts/bot-service';
import type { OwnerOptions } from './owner-commands';
import {
  ownerCommandsStore,
  ownerOutcome,
  type OwnerRequestRow,
} from '../storage/owner-command-store';
import { StorageError } from '../storage/errors';

type Card = {
  title: string;
  target: string;
  consequences: string;
  revision?: number;
  needsReason?: boolean;
};
export function createOwnerOperator(options: OwnerOptions) {
  const { ownerId, storage, lifecycle, signal } = options;
  const store = ownerCommandsStore(storage);
  const stale = { ok: false, error: 'stale_request' } as const;
  function valid(row: OwnerRequestRow) {
    return (
      row.state === 'shown' &&
      row.expires_at !== null &&
      Date.now() < row.expires_at &&
      !signal.aborted
    );
  }
  return async (request: OperatorRequest): Promise<ServiceReply> => {
    if (signal.aborted) return { ok: false, error: 'unavailable' };
    store.expire(ownerId);
    if (request.operation === 'operator_next') {
      const row = store.next(ownerId);
      return {
        ok: true,
        value: {
          card: row?.card
            ? {
                ...JSON.parse(row.card),
                requestId: row.request_key,
                ticket: row.ticket,
                expiresAt: row.expires_at,
              }
            : null,
        },
      };
    }
    try {
      {
        const row = store.get(ownerId, request.requestId);
        if (!row || request.ticket !== row.ticket) return { ok: false, error: 'forbidden' };
        if (row.state !== 'pending' && row.state !== 'shown') return ownerOutcome(row);
        const card = JSON.parse(row.card!) as Card;
        if (row.operation !== 'prepare_chat_reset' || !row.reference) return stale;
        if (
          !lifecycle
            .pausedConnections('vk', ownerId)
            .some(
              (r) =>
                r.chatId === row.chat_id &&
                r.generation === row.generation &&
                r.revision === card.revision,
            )
        )
          return store.finish(row, stale);
        if (request.operation === 'operator_shown') {
          if (row.state === 'pending') {
            return store.atomic(() => {
              if (!lifecycle.resetWarningDelivered(ownerId, row.reference!, 1))
                return store.finish(row, stale);
              store.shown(row);
              return { ok: true, value: { state: 'shown' } };
            });
          }
          return { ok: true, value: { state: 'shown' } };
        }
        if (!valid(row) || request.reason !== undefined) return stale;
        const confirm = request.decision === 'once';
        const reply = {
          ok: true,
          value: { state: confirm ? 'confirmed' : 'cancelled', chatId: row.chat_id },
        } as const;
        if (confirm) {
          lifecycle.answerPausedReset(ownerId, row.reference, 2, true, 'tui', () =>
            store.finish(store.get(ownerId, row.request_key)!, reply),
          );
          return reply;
        }
        return store.atomic(() => {
          lifecycle.answerPausedReset(ownerId, row.reference!, 2, false, 'tui');
          return store.finish(row, reply, 'cancelled');
        });
      }
    } catch (error) {
      if (
        error instanceof StorageError &&
        ['stale_scope', 'uncertain_connection'].includes(error.code)
      )
        return stale;
      throw error;
    }
  };
}
