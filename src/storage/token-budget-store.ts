import type { Database } from 'better-sqlite3';
import type { ChatId, ConnectionScope, HumanMembership } from '../contracts/index';
import type { LlmUsage } from '../llm/types';
import type { ModelAttemptMeter } from '../contracts/chat-metrics';
import {
  reconcileModelMetrics,
  recordFailedModelAttempt,
  recordSentModelAttempt,
} from './chat-request-metrics-store';
import type { LifecycleBackend } from './lifecycle-store';
import type { Connection } from './connection';
type BudgetScope = Pick<ConnectionScope, 'chatId' | 'generation'>;
import { StorageError } from './errors';
import { compositeId, object, requireInput, timestamp } from './validation';
import { createChatStore } from './chats';
import { applyParticipantSnapshot, participantSync } from './participant-registry';

import {
  limits,
  readBudget,
  tokenBudgetWindowMs,
  type TokenReservation,
} from './token-budget-read';
export { tokenBudgetWindowMs, type TokenReservation } from './token-budget-read';

const maxStoredPeople = 600_479_950_316;

/** Намерение родительской очереди, отдельно от списания за фактическую попытку. */
export type FinalBudget = { readonly protect: number } | 'consume';

export interface TokenBudgetPatch {
  readonly total?: number | null;
  readonly initiative?: number | null;
}
export function profileUpdateAllowance(
  db: Database,
  scope: BudgetScope,
  group: boolean,
  now: number,
) {
  const { total, profileUpdate } = readBudget(db, scope, group, now);
  const available = BigInt(total.remaining);
  const profile = BigInt(profileUpdate.remaining);
  // Доля 5% помещается в безопасное целое при любом пределе из существующей схемы.
  return Number(available < profile ? available : profile);
}

export function canReserveTokens(
  db: Database,
  scope: ConnectionScope,
  group: boolean,
  attempt: TokenReservation,
  now: number,
  final?: { readonly jobId: number; readonly budget: FinalBudget },
  minimum = 0,
) {
  requireInput(
    typeof attempt.key === 'string' && attempt.key.length > 0 && attempt.key.length <= 256,
  );
  requireInput(
    ['direct', 'initiative', 'profile_update', 'summary', 'gate_name', 'gate_initiative'].includes(
      attempt.purpose,
    ),
  );
  timestamp(attempt.input);
  timestamp(attempt.output);
  const current = readBudget(db, scope, group, now, final?.jobId);
  let protectedAmount = 0;
  if (final && final.budget !== 'consume') {
    timestamp(final.budget.protect);
    const prior = db
      .prepare(
        "SELECT final_budget FROM queue_jobs WHERE id=? AND chat_id=? AND generation=? AND state='running'",
      )
      .pluck()
      .get(final.jobId, scope.chatId, scope.generation);
    requireInput(typeof prior === 'number');
    protectedAmount = Math.max(prior, final.budget.protect);
  }
  timestamp(protectedAmount);
  const requested = BigInt(attempt.input) + BigInt(attempt.output) + BigInt(protectedAmount);
  const budget = attempt.purpose === 'summary' ? (current.summary ?? current.total) : current.total;
  if (minimum > budget.remaining) return false;
  if (budget.confirmed + budget.reserved + requested > BigInt(budget.limit)) return false;
  if (
    (attempt.purpose === 'initiative' || attempt.purpose === 'gate_initiative') &&
    (!current.initiative ||
      current.initiative.confirmed + current.initiative.reserved + requested >
        BigInt(current.initiative.limit))
  )
    return false;
  if (attempt.purpose === 'profile_update' && requested > BigInt(current.profileUpdate.remaining))
    return false;
  return !db
    .prepare(
      'SELECT 1 FROM token_budget_attempts WHERE chat_id=? AND generation=? AND attempt_key=?',
    )
    .get(scope.chatId, scope.generation, attempt.key);
}

export function insertTokenReservation(
  db: Database,
  scope: ConnectionScope,
  attempt: TokenReservation,
  now: number,
) {
  db.prepare(
    `INSERT INTO token_budget_attempts(chat_id,generation,attempt_key,admitted_at,purpose,input_reserve,output_reserve)
     VALUES(?,?,?,?,?,?,?)`,
  ).run(
    scope.chatId,
    scope.generation,
    attempt.key,
    now,
    attempt.purpose,
    attempt.input,
    attempt.output,
  );
}

export function reconcileTokenReservation(
  db: Database,
  scope: ConnectionScope,
  key: string,
  usage: LlmUsage,
) {
  if (usage.input !== null) timestamp(usage.input);
  if (usage.output !== null) timestamp(usage.output);
  return db
    .transaction(() => {
      const budget =
        db
          .prepare(
            `UPDATE token_budget_attempts
       SET input_tokens=coalesce(input_tokens,?),output_tokens=coalesce(output_tokens,?)
       WHERE chat_id=? AND generation=? AND attempt_key=?`,
          )
          .run(usage.input, usage.output, scope.chatId, scope.generation, key).changes === 1;
      return reconcileModelMetrics(db, scope, key, usage) || budget;
    })
    .immediate();
}

export function deleteUnsentTokenReservation(db: Database, scope: BudgetScope, key: string) {
  return (
    db
      .prepare(
        `DELETE FROM token_budget_attempts WHERE chat_id=? AND generation=? AND attempt_key=?
         AND input_tokens IS NULL AND output_tokens IS NULL
         AND NOT EXISTS(SELECT 1 FROM chat_metrics_attempts m WHERE m.chat_id=token_budget_attempts.chat_id
           AND m.generation=token_budget_attempts.generation AND m.attempt_key=token_budget_attempts.attempt_key)`,
      )
      .run(scope.chatId, scope.generation, key).changes === 1
  );
}

export function createTokenAttemptMeter(
  connection: Connection,
  lifecycle: Pick<LifecycleBackend, 'transaction'>,
  scope: ConnectionScope,
  key: string,
  cancelBeforeSend: () => void,
  detail?: import('../contracts/token-breakdown').AttemptDetail,
): ModelAttemptMeter {
  return {
    cancelBeforeSend,
    sent: () =>
      lifecycle.transaction(scope, (db) =>
        recordSentModelAttempt(db, scope, key, undefined, Date.now(), detail),
      ),
    failed: () =>
      connection.run((db) =>
        db.transaction(() => recordFailedModelAttempt(db, scope, key)).immediate(),
      ),
  };
}

export function pruneTokenBudget(db: Database, now: number) {
  timestamp(now);
  db.prepare('DELETE FROM persona_wordings WHERE expires_at<=?').run(now);
  return db
    .prepare(
      'DELETE FROM token_budget_attempts WHERE rowid IN (SELECT rowid FROM token_budget_attempts WHERE admitted_at<=? ORDER BY admitted_at LIMIT 1000)',
    )
    .run(now - tokenBudgetWindowMs).changes;
}

interface MembershipObservation extends BudgetScope {
  readonly number: number;
  readonly revision: number;
  readonly startedAt: number;
  readonly connectionRevision: number;
}

export function createTokenBudgetStore(connection: Connection, lifecycle: LifecycleBackend) {
  const chats = createChatStore(connection);
  function write(
    scope: ConnectionScope,
    group: boolean,
    patch: TokenBudgetPatch,
    now: number,
    committed?: () => void,
    expected?: TokenBudgetPatch,
  ) {
    object(patch, ['total', 'initiative']);
    requireInput(group || !Object.hasOwn(patch, 'initiative'));
    for (const name of ['total', 'initiative'] as const) {
      if (Object.hasOwn(patch, name) && patch[name] !== null) timestamp(patch[name]);
    }
    return lifecycle.transaction(scope, (db) => {
      const previous = limits(db, scope);
      if (
        expected &&
        (['total', 'initiative'] as const).some(
          (field) => Object.hasOwn(patch, field) && previous[field] !== expected[field],
        )
      )
        return null;
      db.prepare(
        `INSERT INTO chat_token_budgets(chat_id,generation,total_limit,initiative_limit) VALUES(?,?,?,?)
           ON CONFLICT(chat_id,generation) DO UPDATE SET total_limit=excluded.total_limit,initiative_limit=excluded.initiative_limit`,
      ).run(
        scope.chatId,
        scope.generation,
        patch.total === undefined ? previous.total : patch.total,
        patch.initiative === undefined ? previous.initiative : patch.initiative,
      );
      committed?.();
      return readBudget(db, scope, group, now);
    });
  }
  return {
    overview(isGroupChat: (chatId: ChatId) => boolean, now: number) {
      timestamp(now);
      return connection.run((db) =>
        db.transaction(() => {
          const scopes = db
            .prepare('SELECT chat_id AS chatId,generation FROM chat_connections ORDER BY chat_id')
            .all() as BudgetScope[];
          const chats = scopes.map((scope) => ({
            ...scope,
            ...readBudget(db, scope, isGroupChat(scope.chatId), now),
          }));
          return { period: { from: now - tokenBudgetWindowMs, through: now }, chats };
        })(),
      );
    },
    read(scope: ConnectionScope, group: boolean, now: number, omitJob?: number) {
      return lifecycle.transaction(scope, (db) => readBudget(db, scope, group, now, omitJob));
    },
    readConfigured(scope: ConnectionScope, group: boolean, now: number) {
      return lifecycle.transaction(scope, (db) => ({
        value: readBudget(db, scope, group, now),
        configured: limits(db, scope),
      }));
    },
    update(
      scope: ConnectionScope,
      group: boolean,
      patch: TokenBudgetPatch,
      now: number,
      committed?: () => void,
    ) {
      return write(scope, group, patch, now, committed)!;
    },
    updateIfCurrent(
      scope: ConnectionScope,
      group: boolean,
      patch: TokenBudgetPatch,
      now: number,
      expected: TokenBudgetPatch,
      committed?: () => void,
    ) {
      return write(scope, group, patch, now, committed, expected);
    },
    beginObservation(scope: ConnectionScope, now = Date.now()): MembershipObservation {
      timestamp(now);
      return lifecycle.transaction(scope, (db) => {
        const row = db
          .prepare(
            `INSERT INTO chat_token_budgets(chat_id,generation,observation) VALUES(?,?,1)
           ON CONFLICT(chat_id,generation) DO UPDATE SET observation=observation+1
           WHERE observation<9007199254740991 RETURNING observation`,
          )
          .get(scope.chatId, scope.generation) as { observation: number } | undefined;
        if (!row) throw new StorageError('operation_failed');
        db.prepare(
          `INSERT INTO participant_sync(chat_id,generation,last_attempt_at) VALUES(?,?,?)
          ON CONFLICT(chat_id,generation) DO UPDATE SET
          last_attempt_at=excluded.last_attempt_at,last_attempt_complete=NULL`,
        ).run(scope.chatId, scope.generation, now);
        return {
          chatId: scope.chatId,
          generation: scope.generation,
          number: row.observation,
          startedAt: now,
          revision: participantSync(db, scope).revision,
          connectionRevision: lifecycle.assertScope(db, scope).revision,
        };
      });
    },
    finishObservation(
      scope: ConnectionScope,
      observation: MembershipObservation,
      membership: HumanMembership,
      now = Date.now(),
    ) {
      timestamp(now);
      if (membership.complete) {
        const { people, members } = membership;
        timestamp(people);
        requireInput(people <= maxStoredPeople && people === members.length);
        const platform = scope.chatId.split(':')[0];
        const users = new Set(
          members.map(({ userId, role }) => {
            compositeId(userId);
            requireInput(
              userId.split(':')[0] === platform && ['member', 'admin', 'unknown'].includes(role),
            );
            return userId;
          }),
        );
        requireInput(users.size === people);
      }
      return lifecycle.transaction(scope, (db) => {
        if (
          observation.chatId !== scope.chatId ||
          observation.generation !== scope.generation ||
          lifecycle.assertScope(db, scope).revision !== observation.connectionRevision
        )
          return false;
        const current = db
          .prepare('SELECT observation FROM chat_token_budgets WHERE chat_id=? AND generation=?')
          .get(scope.chatId, scope.generation) as { observation: number } | undefined;
        const sync = participantSync(db, scope);
        if (
          current?.observation !== observation.number ||
          sync.lastAttemptAt !== observation.startedAt ||
          sync.lastAttemptComplete !== null
        )
          return false;
        if (!membership.complete || sync.revision !== observation.revision) {
          db.prepare(
            "INSERT OR IGNORE INTO participant_activity_gaps(chat_id,generation,kind,started_at) VALUES(?,?,'roster',?)",
          ).run(scope.chatId, scope.generation, observation.startedAt);
          db.prepare(
            'UPDATE participant_sync SET last_attempt_complete=0,needs_sync=1 WHERE chat_id=? AND generation=?',
          ).run(scope.chatId, scope.generation);
          return false;
        }

        const at = Math.max(now, observation.startedAt);
        if (membership.people > 0 && !chats.get(scope.chatId))
          chats.create(scope.chatId, { responseMode: 'normal', enabled: true, createdAt: at });
        applyParticipantSnapshot(db, scope, membership.members, at, observation.startedAt);
        db.prepare('UPDATE chat_token_budgets SET people=? WHERE chat_id=? AND generation=?').run(
          membership.people,
          scope.chatId,
          scope.generation,
        );
        db.prepare(
          `UPDATE participant_sync SET last_attempt_complete=1,last_complete_started_at=?,
          last_complete_at=?,needs_sync=0 WHERE chat_id=? AND generation=?`,
        ).run(observation.startedAt, at, scope.chatId, scope.generation);
        return true;
      });
    },
    reserve(scope: ConnectionScope, group: boolean, attempt: TokenReservation, now: number) {
      return lifecycle.transaction(scope, (db) => {
        if (!canReserveTokens(db, scope, group, attempt, now)) return false;
        insertTokenReservation(db, scope, attempt, now);
        return true;
      });
    },
    meter(
      scope: ConnectionScope,
      key: string,
      detail?: import('../contracts/token-breakdown').AttemptDetail,
    ) {
      return createTokenAttemptMeter(
        connection,
        lifecycle,
        scope,
        key,
        () => {
          connection.run((db) => deleteUnsentTokenReservation(db, scope, key));
        },
        detail,
      );
    },
    reconcile(scope: ConnectionScope, key: string, usage: LlmUsage) {
      return lifecycle.transaction(scope, (db) => reconcileTokenReservation(db, scope, key, usage));
    },
  };
}

const stores = new WeakMap<object, ReturnType<typeof createTokenBudgetStore>>();
export function registerTokenBudgets(
  storage: object,
  store: ReturnType<typeof createTokenBudgetStore>,
) {
  stores.set(storage, store);
}

export function tokenBudgetStore(storage: object) {
  const store = stores.get(storage);
  if (!store) throw new StorageError('invalid_input');
  return store;
}
