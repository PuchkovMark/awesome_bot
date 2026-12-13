import type { OperatorRequest } from '../contracts/owner-operator';
import type { ServiceReply } from '../contracts/bot-service';
import type { OwnerOptions } from './owner-commands';
import type { UserId } from '../contracts/index';
import { adminAction, adminAudit } from './owner-admin';
import {
  ownerCommandsStore,
  ownerOutcome,
  type OwnerRequestRow,
} from '../storage/owner-command-store';
import { adminRecoveryStore } from '../storage/admin-recovery-store';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { applyPrivacyDecision, readOwnerExport } from './owner-privacy';
import { personalDataStore } from '../storage/personal-data-store';
import { StorageError } from '../storage/errors';

export interface OperatorCard {
  kind?: 'confirm' | 'audit' | 'receipt' | 'export';
  title: string;
  target: string;
  consequences: string;
  revision?: number;
  userId?: UserId;
  needsReason?: boolean;
}
const stale = { ok: false, error: 'stale_request' } as const;
const forbidden = { ok: false, error: 'forbidden' } as const;
export function createOwnerOperator(
  options: OwnerOptions,
  bridge?: { issue(): unknown; detach(): void; status(): unknown },
) {
  const { ownerId, storage, lifecycle, signal } = options;
  const store = ownerCommandsStore(storage);
  function live(row: OwnerRequestRow, card: OperatorCard) {
    if (!row.chat_id || !row.generation) return false;
    const version = lifecycleBackend(storage).begin(row.chat_id).expected;
    return (
      !signal.aborted &&
      version.generation === row.generation &&
      (card.revision === undefined || card.revision === version.revision)
    );
  }
  return async (request: OperatorRequest): Promise<ServiceReply> => {
    if (signal.aborted) return { ok: false, error: 'unavailable' };
    if (!('requestId' in request) && request.operation !== 'operator_next') {
      if (!bridge) return { ok: false, error: 'unavailable' };
      if (request.operation === 'operator_link') return { ok: true, value: bridge.issue() };
      if (request.operation === 'operator_unlink') bridge.detach();
      return { ok: true, value: bridge.status() };
    }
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
    const row = store.get(ownerId, request.requestId);
    if (!row || request.ticket !== row.ticket) return forbidden;
    if (row.state !== 'pending' && row.state !== 'shown') return ownerOutcome(row);
    const card = JSON.parse(row.card!) as OperatorCard;
    try {
      if (!live(row, card)) return store.finish(row, stale);
      if (card.kind === 'export') {
        if (request.operation === 'operator_decide') return forbidden;
        if (request.operation !== 'operator_shown' && row.state !== 'shown') return stale;
        if (
          request.operation !== 'operator_shown' &&
          (!('hash' in request) || request.hash !== row.reference)
        )
          return forbidden;
        return store.atomic(() => {
          const snapshot = readOwnerExport(options, row);
          try {
            if (snapshot.hash !== row.reference) return store.finish(row, stale);
            if (request.operation === 'operator_shown') {
              store.shown(row);
              return { ok: true, value: { hash: snapshot.hash, size: snapshot.data.length } };
            }
            if (request.operation === 'operator_chunk') {
              if (request.offset >= snapshot.data.length) return forbidden;
              const data = snapshot.data
                .subarray(request.offset, request.offset + 49152)
                .toString('base64');
              return { ok: true, value: { data } };
            }
            personalDataStore(storage).finishExport(snapshot.scope, ownerId, 'tui/' + row.id);
            return store.finish(row, { ok: true, value: { state: 'delivered' } });
          } finally {
            snapshot.data.fill(0);
          }
        });
      }
      if (request.operation === 'operator_shown') {
        const shown = store.atomic(() => {
          if (row.state === 'pending') {
            if (
              row.operation === 'prepare_chat_reset' &&
              !lifecycle.resetWarningDelivered(ownerId, row.reference!, 1)
            )
              return store.finish(row, stale);
            store.shown(row);
          }
          return { ok: true, value: { state: 'shown' } } as const;
        });
        if (shown.ok && card.kind === 'audit' && card.userId)
          return await adminAudit(options, row, card.userId);
        return shown;
      }
      if (row.state !== 'shown' || row.expires_at === null || row.expires_at <= Date.now())
        return stale;
      if (request.operation === 'operator_ack') {
        if (card.kind === 'receipt' && row.reference && row.chat_id) {
          const recovery = adminRecoveryStore(storage);
          return store.atomic(() => {
            const scope = lifecycle.admissionScope(row.chat_id!);
            const id = Number(row.reference);
            const claim = recovery.claim(scope, ownerId, id, Date.now());
            if (claim) {
              recovery.recordReceipt(scope, claim, String(row.id));
              recovery.finish(scope, claim, null);
            } else if (recovery.operation(ownerId, id)?.state !== 'delivered') return stale;
            return store.finish(row, { ok: true, value: { state: 'delivered' } });
          });
        }
        if (card.kind === 'audit')
          return store.finish(row, { ok: true, value: { state: 'delivered' } });
        return forbidden;
      }
      if (request.operation !== 'operator_decide' || (card.kind && card.kind !== 'confirm'))
        return forbidden;
      const confirm = request.decision === 'once';
      const reply = {
        ok: true,
        value: { state: confirm ? 'confirmed' : 'cancelled', chatId: row.chat_id },
      } as const;
      if (
        row.operation === 'prepare_history_clear' ||
        row.operation === 'prepare_personal_deletion'
      ) {
        if (request.reason !== undefined) return forbidden;
        if (!confirm) return store.finish(row, reply, 'cancelled');
        return await applyPrivacyDecision(options, row);
      }
      if (row.operation === 'prepare_admin_revoke' && card.userId) {
        if (!confirm) return store.finish(row, reply, 'cancelled');
        if (!request.reason?.trim() || card.revision === undefined)
          return { ok: false, error: 'invalid_request' };
        const response = await adminAction(options, row, card.userId, 'revoke', {
          revision: card.revision,
          reason: request.reason,
        });
        const latest = store.get(ownerId, row.request_key)!;
        if (latest.state !== 'shown') return ownerOutcome(latest);
        return store.finish(latest, response);
      }
      if (row.operation !== 'prepare_chat_reset' || !row.reference || request.reason !== undefined)
        return forbidden;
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
    } catch (error) {
      if (
        error instanceof StorageError &&
        (['stale_scope', 'uncertain_connection'].includes(error.code) ||
          (card.kind === 'export' && error.code === 'invalid_input'))
      ) {
        const latest = store.get(ownerId, row.request_key);
        return latest && (latest.state === 'shown' || latest.state === 'pending')
          ? store.finish(latest, stale)
          : latest
            ? ownerOutcome(latest)
            : stale;
      }
      throw error;
    }
  };
}
