import { inPrivateScope, installPrivateContextScope } from './private-context-scope';
import type { Database } from 'better-sqlite3';
import type {
  ChatId,
  ConnectionPauseReason,
  ConnectionScope,
  ConnectionVersion,
  KnownBoolean,
  LifecycleObservation,
  MembershipEvent,
  PausedConnection,
  RecoveryVersion,
  UserId,
} from '../contracts/index';
import type { Connection } from './connection';
import { claimPausedReset, pausedResetStore } from './paused-reset-store';
import { advanceClock } from './lifecycle-clock';
import { StorageError } from './errors';
import { compositeId, requireInput, timestamp } from './validation';
import { setAdminPresence } from './admin-recovery-store';
import {
  createRecoveryReader,
  recoveryVersion,
  restrictPreviousSources,
} from './connection-recovery';

interface State {
  chatId: ChatId;
  generation: number;
  revision: number;
  state: 'active' | 'uncertain';
  creatorId: string | null;
  inviterId: string | null;
  sourceRevision: number | null;
  pauseReason: ConnectionPauseReason | null;
}
interface Expected {
  chatId: ChatId;
  generation: number | null;
  revision: number | null;
  clock: number;
}
export interface Verification {
  readonly expected: Expected;
}
export interface AdministrationInvite {
  readonly actorId: UserId;
  readonly messageId: number;
  readonly timestamp: number;
}
export function installAuthorities(db: Database, chatId: ChatId, grantedAt = Date.now()) {
  timestamp(grantedAt);
  for (const [basis, column] of [
    ['creator', 'creator_id'],
    ['inviter', 'inviter_id'],
  ] as const) {
    db.prepare(
      `INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at,granted_by)
      SELECT c.chat_id,c.${column},?,?,NULL FROM chat_connections c JOIN chats s USING(chat_id)
      WHERE c.chat_id=? AND c.state='active' AND c.${basis}_applied=0 AND c.${column} IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM active_admin_denials r WHERE r.chat_id=c.chat_id AND r.user_id=c.${column})
      ON CONFLICT DO NOTHING`,
    ).run(basis, grantedAt, chatId);
    db.prepare(
      `UPDATE chat_connections SET ${basis}_applied=1 WHERE chat_id=? AND state='active' AND EXISTS(SELECT 1 FROM chats WHERE chat_id=?)`,
    ).run(chatId, chatId);
  }
}
export function removeStoredChat(db: Database, chatId: ChatId): void {
  const lease = db
    .prepare(
      'SELECT token,expires_at AS expires,safety_ms AS safety FROM queue_lease WHERE singleton=1',
    )
    .get() as { token: string | null; expires: number; safety: number };
  const guarded = lease.token !== null && lease.expires > Date.now();
  if (guarded && lease.expires - Date.now() <= lease.safety)
    throw new StorageError('queue_lost_ownership');
  for (const table of [
    'response_traces',
    'notice_periods',
    'queue_jobs',
    'queue_turns',
    'chat_content_selections',
    'local_content_versions',
    'profile_facts',
    'participant_profiles',
    'chat_participants',
    'bot_admin_revocation_audit',
    'bot_admin_revocations',
    'bot_admin_grants',
    'bot_admin_controls',
    'messages',
    'chats',
    'chat_connections',
  ]) {
    db.prepare(`DELETE FROM ${table} WHERE chat_id=?`).run(chatId);
  }
  if (
    guarded &&
    !db
      .prepare('SELECT 1 FROM queue_lease WHERE singleton=1 AND token=? AND expires_at>?')
      .get(lease.token, Date.now())
  )
    throw new StorageError('queue_lost_ownership');
  advanceClock(db);
}

export function createLifecycleBackend(connection: Connection) {
  connection.run(installPrivateContextScope);
  const scopes = new WeakMap<object, { revision: number | null; sourceRevision: number | null }>();
  const checks = new WeakSet<object>();
  function read(db: Database, chatId: ChatId): State | null {
    return (
      (db
        .prepare(
          'SELECT c.chat_id AS chatId,c.generation,c.revision,c.state,c.pause_reason AS pauseReason,c.creator_id AS creatorId,c.inviter_id AS inviterId,b.revision AS sourceRevision FROM chat_connections c LEFT JOIN connection_source_boundaries b USING(chat_id,generation) WHERE c.chat_id=?',
        )
        .get(chatId) as State | undefined) ?? null
    );
  }
  function clock(db: Database) {
    return (
      db.prepare('SELECT value FROM lifecycle_clock WHERE singleton=1').get() as { value: number }
    ).value;
  }
  function matches(db: Database, expected: Expected) {
    const state = read(db, expected.chatId);
    return expected.generation === null
      ? state === null && clock(db) === expected.clock
      : state?.generation === expected.generation && state.revision === expected.revision;
  }
  function issue(state: State, pinRevision = false): ConnectionScope {
    const scope = Object.freeze({
      chatId: state.chatId,
      generation: state.generation,
    }) as ConnectionScope;
    scopes.set(scope, {
      revision: pinRevision ? state.revision : null,
      sourceRevision: state.sourceRevision,
    });
    return scope;
  }
  function bump(db: Database, chatId: ChatId) {
    const result = db
      .prepare(
        'UPDATE chat_connections SET revision=revision+1 WHERE chat_id=? AND revision<9007199254740991',
      )
      .run(chatId);
    if (result.changes !== 1) throw new StorageError('operation_failed');
  }
  function create(
    db: Database,
    chatId: ChatId,
    state: State['state'],
    reason: ConnectionPauseReason | null = null,
  ) {
    const generation = advanceClock(db);
    db.prepare(
      'INSERT INTO chat_connections(chat_id,generation,revision,state,pause_reason,established) VALUES (?,?,0,?,?,?)',
    ).run(chatId, generation, state, reason, Number(state === 'active'));
    db.prepare('INSERT INTO chat_metrics_collection VALUES (?,?,?)').run(
      chatId,
      generation,
      Date.now(),
    );
  }
  function markUncertain(
    db: Database,
    chatId: ChatId,
    state: State | null,
    reason: ConnectionPauseReason,
  ) {
    if (!state) {
      create(db, chatId, 'uncertain', reason);
      return;
    }
    const result = db
      .prepare(
        `UPDATE chat_connections SET state='uncertain',revision=revision+1,pause_reason=?
        WHERE chat_id=? AND revision<9007199254740991`,
      )
      .run(reason, chatId);
    if (result.changes !== 1) throw new StorageError('operation_failed');
    db.prepare('DELETE FROM admin_presence WHERE chat_id=?').run(chatId);
    db.prepare('UPDATE admin_observations SET community_admin=NULL WHERE chat_id=?').run(chatId);
    db.prepare(
      `UPDATE admin_recovery_operations SET state='pending_delivery',reason='interrupted'
      WHERE chat_id=? AND state='sending'`,
    ).run(chatId);
  }
  function assertScope(db: Database, scope: ConnectionScope) {
    requireInput(typeof scope === 'object' && scope !== null && scopes.has(scope));
    const state = read(db, scope.chatId);
    if (!state || state.generation !== scope.generation) throw new StorageError('stale_scope');
    if (state.state !== 'active') throw new StorageError('uncertain_connection');
    const issued = scopes.get(scope)!;
    if (
      issued.sourceRevision !== state.sourceRevision ||
      (issued.revision !== null && issued.revision !== state.revision)
    )
      throw new StorageError('stale_scope');
    return state;
  }
  function applyAdminMembership(
    db: Database,
    scope: ConnectionScope,
    userId: UserId,
    present: boolean,
    messageId: number,
    at: number,
  ) {
    if (
      db
        .prepare(
          'SELECT 1 FROM participant_events WHERE chat_id=? AND generation=? AND event_key=?',
        )
        .get(scope.chatId, scope.generation, 'message:' + messageId)
    )
      return false;
    compositeId(userId);
    timestamp(at);
    requireInput(
      userId.split(':')[0] === scope.chatId.split(':')[0] &&
        Number.isSafeInteger(messageId) &&
        messageId > 0,
    );
    const previous = db
      .prepare(
        `SELECT last_membership_id AS last,opened_at AS opened
          FROM admin_observations WHERE chat_id=? AND generation=?`,
      )
      .get(scope.chatId, scope.generation) as { last: number; opened: number | null } | undefined;
    if (
      previous &&
      (messageId <= previous.last ||
        (previous.opened !== null && at < Math.ceil(previous.opened / 1000) * 1000))
    )
      return false;
    const member = db
      .prepare(
        'SELECT event_id AS id FROM admin_presence WHERE chat_id=? AND generation=? AND user_id=?',
      )
      .get(scope.chatId, scope.generation, userId) as { id: number | null } | undefined;
    if (member?.id != null && member.id >= messageId) return false;
    if (
      db
        .prepare('SELECT 1 FROM bot_admin_grants WHERE chat_id=? AND user_id=?')
        .get(scope.chatId, userId)
    ) {
      setAdminPresence(db, scope, userId, present, messageId);
      if (!present)
        db.prepare(
          "DELETE FROM bot_admin_grants WHERE chat_id=? AND user_id=? AND basis='explicit'",
        ).run(scope.chatId, userId);
    }
    bump(db, scope.chatId);
    return true;
  }
  return {
    assertScope,
    sourceRevision(scope: ConnectionScope) {
      return connection.run((db) => assertScope(db, scope).sourceRevision);
    },
    wasRecovered(scope: ConnectionScope) {
      return connection.run(
        (db) =>
          assertScope(db, scope).sourceRevision !== null ||
          !!db
            .prepare(
              'SELECT 1 FROM connection_observations WHERE chat_id=? AND generation=? AND resumed_revision IS NOT NULL',
            )
            .get(scope.chatId, scope.generation),
      );
    },
    recovery: createRecoveryReader(connection),
    recoveredAdmission(expected: RecoveryVersion) {
      return connection.run((db) => {
        const state = read(db, expected.chatId);
        if (
          state?.state !== 'active' ||
          state.generation !== expected.generation ||
          state.revision !== expected.revision + 1
        )
          return;
        const allowed = db
          .prepare(
            `SELECT 1 FROM chat_connections c LEFT JOIN chats s USING(chat_id)
          JOIN connection_observations o USING(chat_id,generation)
          LEFT JOIN chat_controls k USING(chat_id,generation) WHERE c.chat_id=? AND coalesce(s.enabled,1)=1 AND coalesce(k.response_revision,0)=? AND o.resumed_revision=?`,
          )
          .get(expected.chatId, expected.controlRevision, expected.revision);
        if (allowed) return issue(state, true);
      });
    },
    resume(expected: RecoveryVersion, freshSources: boolean | 'checkpoint') {
      return connection.run((db) =>
        db
          .transaction(() => {
            const valid = recoveryVersion(db, expected.chatId);
            if (
              !valid ||
              valid.revision !== expected.revision ||
              valid.generation !== expected.generation ||
              valid.controlRevision !== expected.controlRevision
            )
              return undefined;
            const gap = db
              .prepare('DELETE FROM connection_poll_gaps WHERE chat_id=? AND generation=?')
              .run(expected.chatId, expected.generation).changes;
            if (freshSources === true || (freshSources === 'checkpoint' && gap))
              restrictPreviousSources(db, expected);
            else if (freshSources === false)
              db.prepare(
                `INSERT INTO connection_source_boundaries VALUES (?,?,?,0,0,0,0)
          ON CONFLICT(chat_id) DO UPDATE SET revision=excluded.revision`,
              ).run(expected.chatId, expected.generation, expected.revision);
            db.prepare(
              `INSERT INTO connection_observations(chat_id,generation,resumed_revision) VALUES(?,?,?)
              ON CONFLICT(chat_id) DO UPDATE SET resumed_revision=excluded.resumed_revision`,
            ).run(expected.chatId, expected.generation, expected.revision);
            bump(db, expected.chatId);
            db.prepare(
              "UPDATE chat_connections SET state='active',pause_reason=NULL WHERE chat_id=?",
            ).run(expected.chatId);
            return issue(read(db, expected.chatId)!, true);
          })
          .immediate(),
      );
    },
    pauseActivePlatform(db: Database, platform: string, reason: ConnectionPauseReason) {
      requireInput(db.inTransaction && /^[a-z][a-z0-9_-]*$/u.test(platform));
      const prefix = platform + ':';
      const where = "state='active' AND substr(chat_id,1,?)=?";
      if (
        db
          .prepare(
            `SELECT 1 FROM chat_connections WHERE ${where} AND revision=9007199254740991 LIMIT 1`,
          )
          .get(prefix.length, prefix)
      )
        throw new StorageError('operation_failed');
      db.prepare(
        `DELETE FROM admin_presence WHERE chat_id IN (SELECT chat_id FROM chat_connections WHERE ${where})`,
      ).run(prefix.length, prefix);
      db.prepare(
        `UPDATE admin_observations SET community_admin=NULL
        WHERE chat_id IN (SELECT chat_id FROM chat_connections WHERE ${where})`,
      ).run(prefix.length, prefix);
      db.prepare(
        `UPDATE chat_connections SET state='uncertain',revision=revision+1,pause_reason=?
        WHERE ${where}`,
      ).run(reason, prefix.length, prefix);
    },
    cabinetChats(after: string, day: number, limit: number) {
      type Row = Pick<
        import('../contracts/cabinet-bot').CabinetChat,
        | 'chatId'
        | 'generation'
        | 'revision'
        | 'title'
        | 'state'
        | 'mode'
        | 'reason'
        | 'startedAt'
        | 'images'
        | 'web'
      > & { enabled: number };
      return connection.run(
        (db) =>
          db
            .prepare(
              `SELECT c.chat_id AS chatId, c.generation,c.revision,
        substr(s.title,1,256) AS title, c.state,c.pause_reason AS reason,coalesce(s.enabled,1) AS enabled,
        coalesce(s.response_mode,'normal') AS mode,m.started_at AS startedAt,
        coalesce(b.image_requests,0) AS images,coalesce(b.web_requests,0) AS web
        FROM chat_connections c LEFT JOIN chats s USING(chat_id)
        LEFT JOIN chat_media_collection m USING(chat_id,generation)
        LEFT JOIN chat_metrics_buckets b ON b.chat_id=c.chat_id AND b.generation=c.generation
          AND b.grain='day' AND b.bucket_at=? AND b.series='requests'
        WHERE c.chat_id GLOB 'vk:[0-9]*' AND c.chat_id>? ORDER BY c.chat_id LIMIT ?`,
            )
            .all(day, after, limit) as Row[],
      );
    },
    ownerConnections(
      platform: string,
      include: (chatId: ChatId) => boolean,
      after: string,
      limit: number,
    ) {
      return connection.run((db) => {
        const rows: {
          chatId: ChatId;
          generation: number;
          title: string | null;
          state: 'active' | 'uncertain';
          enabled: boolean;
        }[] = [];
        const prefix = platform + ':';
        const query =
          db.prepare(`SELECT c.chat_id AS chatId,c.generation,substr(s.title,1,256) AS title,c.state,coalesce(s.enabled,1) AS enabled
          FROM chat_connections c LEFT JOIN chats s USING(chat_id) WHERE c.chat_id>? AND substr(c.chat_id,1,?)=? ORDER BY c.chat_id`);
        for (const row of query.iterate(after, prefix.length, prefix) as Iterable<
          Omit<(typeof rows)[number], 'enabled'> & { enabled: number }
        >) {
          if (!include(row.chatId)) continue;
          rows.push({ ...row, enabled: row.enabled === 1 });
          if (rows.length === limit) break;
        }
        return rows;
      });
    },
    activeChatIds(platform: string): readonly ChatId[] {
      return connection.run((db) => {
        const prefix = `${platform}:`;
        const rows = db
          .prepare(
            "SELECT chat_id AS chatId FROM chat_connections WHERE state='active' AND substr(chat_id,1,?)=?",
          )
          .all(prefix.length, prefix) as { chatId: ChatId }[];
        return rows.map((row) => row.chatId);
      });
    },
    resets: pausedResetStore(connection),
    pausedConnections(platform: string): readonly PausedConnection[] {
      return connection.run((db) => {
        const prefix = `${platform}:`;
        return db
          .prepare(
            `SELECT chat_id AS chatId,generation,revision,pause_reason AS reason,s.title
            FROM chat_connections LEFT JOIN chats s USING(chat_id) WHERE state='uncertain' AND substr(chat_id,1,?)=?
            ORDER BY chat_id`,
          )
          .all(prefix.length, prefix) as PausedConnection[];
      });
    },
    restore(expected: { readonly chatId: ChatId; readonly generation: number }): ConnectionScope {
      return connection.run((db) => {
        compositeId(expected.chatId);
        const state = read(db, expected.chatId);
        if (!state || state.generation !== expected.generation)
          throw new StorageError('stale_scope');
        if (state.state !== 'active') throw new StorageError('uncertain_connection');
        return issue(state);
      });
    },
    transaction<T>(scope: ConnectionScope, fn: (db: Database) => T): T {
      return connection.run((db) =>
        db
          .transaction(() => {
            assertScope(db, scope);
            const result = inPrivateScope(db, scope, () => fn(db));
            assertScope(db, scope);
            return result;
          })
          .immediate(),
      );
    },
    begin(chatId: ChatId): Verification {
      return connection.run((db) => {
        compositeId(chatId);
        const startedAt = clock(db);
        const state = read(db, chatId);
        const proof = Object.freeze({
          expected: Object.freeze({
            chatId,
            generation: state?.generation ?? null,
            revision: state?.revision ?? null,
            clock: startedAt,
          }),
        });
        checks.add(proof);
        return proof;
      });
    },
    retryOpening(previous: Verification): Verification | undefined {
      const before = previous.expected;
      if (before.generation !== null) return;
      return connection.run((db) =>
        db.transaction(() => {
          const next = this.begin(before.chatId);
          const advances = next.expected.clock - before.clock;
          if (next.expected.generation !== null || advances <= 0) return;
          const { count } = db
            .prepare('SELECT count(*) AS count FROM chat_connections WHERE generation > ?')
            .get(before.clock) as { count: number };
          // Каждое создание занимает один номер. При удалении останется пропуск.
          if (count === advances) return next;
        })(),
      );
    },
    current(chatId: ChatId, pinRevision = false): ConnectionScope {
      return connection.run((db) => {
        compositeId(chatId);
        const state = read(db, chatId);
        if (!state) throw new StorageError('stale_scope');
        if (state.state !== 'active') throw new StorageError('uncertain_connection');
        return issue(state, pinRevision);
      });
    },
    applyConnectionSignal(
      proof: Verification,
      key: string | undefined,
      invite?: AdministrationInvite,
      departure?: number,
    ) {
      return connection.run((db) => {
        requireInput(!db.inTransaction);
        return db
          .transaction(() => {
            requireInput(checks.has(proof));
            checks.delete(proof);
            if (!matches(db, proof.expected)) return { status: 'stale' as const };
            const { chatId } = proof.expected;
            const state = read(db, chatId);
            if (
              state &&
              key !== undefined &&
              db
                .prepare(
                  'SELECT 1 FROM connection_membership_signals WHERE chat_id=? AND generation=? AND signal_key=?',
                )
                .get(chatId, state.generation, key)
            )
              return { status: 'duplicate' as const };

            if (state?.pauseReason !== 'membership_signal' || key !== undefined)
              markUncertain(db, chatId, state, 'membership_signal');
            if (key !== undefined) {
              const connection = read(db, chatId)!;
              if (
                departure !== undefined &&
                String(departure) === key &&
                Number.isSafeInteger(departure) &&
                departure > 0
              )
                db.prepare(
                  `INSERT INTO connection_observations(chat_id,generation,last_departure) VALUES(?,?,?)
                  ON CONFLICT(chat_id) DO UPDATE SET last_departure=max(coalesce(last_departure,0),excluded.last_departure)`,
                ).run(chatId, connection.generation, departure);
              db.prepare(
                'INSERT INTO connection_membership_signals(chat_id,generation,signal_key) VALUES (?,?,?)',
              ).run(chatId, connection.generation, key);
              if (invite && key === String(invite.messageId)) {
                db.prepare(
                  `INSERT INTO admin_observations(chat_id,generation,invite_id,invite_actor,invite_at,invite_revision)
                VALUES (?,?,?,?,?,?) ON CONFLICT(chat_id,generation) DO UPDATE SET invite_id=excluded.invite_id,
                invite_actor=excluded.invite_actor,invite_at=excluded.invite_at,invite_revision=excluded.invite_revision,invite_selected=0
                WHERE (invite_id IS NULL OR invite_id<excluded.invite_id)
                  AND (opened_at IS NULL OR excluded.invite_at >= ((opened_at+999)/1000)*1000)`,
                ).run(
                  chatId,
                  connection.generation,
                  invite.messageId,
                  invite.actorId,
                  invite.timestamp,
                  connection.revision,
                );
              }
            }
            return { status: 'paused' as const };
          })
          .immediate();
      });
    },
    administrationInputs(scope: ConnectionScope) {
      return this.transaction(scope, (db) => {
        const invite = db
          .prepare(
            `SELECT invite_id AS messageId,invite_actor AS actorId,invite_at AS timestamp
          FROM admin_observations JOIN chat_connections USING(chat_id,generation)
          WHERE chat_id=? AND generation=? AND invite_selected=1 AND inviter_id IS NULL`,
          )
          .get(scope.chatId, scope.generation) as AdministrationInvite | undefined;
        const admins = db
          .prepare(
            'SELECT DISTINCT user_id AS userId FROM bot_admin_grants WHERE chat_id=? ORDER BY user_id',
          )
          .all(scope.chatId) as { userId: UserId }[];
        return { invite, admins: admins.map((row) => row.userId) };
      });
    },
    priorDeparture(proof: Verification, arrival: number) {
      return connection.run(
        (db) =>
          db
            .prepare(
              `SELECT last_departure FROM connection_observations
        WHERE chat_id=? AND generation=? AND last_departure<?`,
            )
            .pluck()
            .get(proof.expected.chatId, proof.expected.generation, arrival) as number | undefined,
      );
    },
    replaceConfirmed(proof: Verification, departure: number, arrival: number) {
      return connection.run((db) =>
        db
          .transaction(() => {
            requireInput(checks.has(proof));
            checks.delete(proof);
            if (!matches(db, proof.expected) || this.priorDeparture(proof, arrival) !== departure)
              return false;
            const chat = proof.expected.chatId;
            const disabled = !!db
              .prepare('SELECT 1 FROM chats WHERE chat_id=? AND enabled=0')
              .get(chat);
            removeStoredChat(db, chat);
            create(db, chat, 'uncertain', 'first_seen');
            const generation = read(db, chat)!.generation;
            const record = db.prepare('INSERT INTO connection_membership_signals VALUES(?,?,?)');
            record.run(chat, generation, String(departure));
            record.run(chat, generation, String(arrival));
            if (disabled)
              db.prepare(
                "INSERT INTO chats(chat_id,response_mode,enabled,timezone,created_at) VALUES(?,'normal',0,'UTC',?)",
              ).run(chat, Date.now());
            return true;
          })
          .immediate(),
      );
    },
    observeAdminMembership(
      scope: ConnectionScope,
      userId: UserId,
      present: boolean,
      messageId: number,
      at: number,
    ) {
      return connection.run((db) =>
        db
          .transaction(() => {
            assertScope(db, scope);
            return applyAdminMembership(db, scope, userId, present, messageId, at);
          })
          .immediate(),
      );
    },
    observePendingMembership(
      event: MembershipEvent,
      identity: string | undefined,
      owns: () => boolean,
      observe: (db: Database, scope: ConnectionScope) => void,
    ) {
      connection.run((db) =>
        db
          .transaction(() => {
            if (!owns()) throw new StorageError('queue_lost_ownership');
            if (!recoveryVersion(db, event.chatId)) return;
            const state = read(db, event.chatId)!;
            const scope = issue(state, true);
            if (event.subjectId && identity && event.change !== 'unknown') {
              applyAdminMembership(
                db,
                scope,
                event.subjectId,
                event.change === 'joined' || event.change === 'invited',
                Number(identity),
                event.timestamp,
              );
            }
            observe(db, scope);
            if (!owns()) throw new StorageError('queue_lost_ownership');
          })
          .immediate(),
      );
    },
    applyAdministration(
      proof: Verification,
      observation: LifecycleObservation,
      communityAdmin: KnownBoolean,
    ) {
      return connection.run((db) =>
        db
          .transaction(() => {
            requireInput(checks.has(proof));
            checks.delete(proof);
            if (!matches(db, proof.expected)) return false;
            const state = read(db, proof.expected.chatId);
            if (state?.state !== 'active') return false;
            const { chatId, generation } = state;
            if (observation.confidence === 'uncertain') {
              markUncertain(db, chatId, state, 'verification_uncertain');
              return true;
            }
            db.prepare(
              `INSERT INTO admin_observations(chat_id,generation,community_admin) VALUES (?,?,?)
          ON CONFLICT(chat_id,generation) DO UPDATE SET community_admin=excluded.community_admin`,
            ).run(
              chatId,
              generation,
              typeof communityAdmin === 'boolean' ? Number(communityAdmin) : null,
            );
            if (observation.confidence !== 'confirmed' || observation.bot !== 'present')
              return false;
            let changed = false;
            const recoveryBlocked =
              !!db.prepare('SELECT 1 FROM bot_admin_controls WHERE chat_id=?').get(chatId) &&
              !db
                .prepare(
                  `SELECT 1 FROM admin_presence p JOIN bot_admin_grants g USING(chat_id,user_id)
            WHERE p.chat_id=? AND p.generation=? AND p.present=1`,
                )
                .get(chatId, generation);
            if (observation.creatorId && observation.creatorId !== state.creatorId) {
              db.prepare("DELETE FROM bot_admin_grants WHERE chat_id=? AND basis='creator'").run(
                chatId,
              );
              db.prepare(
                'UPDATE chat_connections SET creator_id=?,creator_applied=? WHERE chat_id=?',
              ).run(observation.creatorId, Number(recoveryBlocked), chatId);
              changed = true;
            }
            if (observation.inviterId && state.inviterId === null) {
              db.prepare(
                'UPDATE chat_connections SET inviter_id=?,inviter_applied=? WHERE chat_id=?',
              ).run(observation.inviterId, Number(recoveryBlocked), chatId);
              changed = true;
            }
            if (changed) installAuthorities(db, chatId);
            for (const userId of observation.members?.ids ?? []) {
              if (
                db
                  .prepare('SELECT 1 FROM bot_admin_grants WHERE chat_id=? AND user_id=?')
                  .get(chatId, userId) &&
                !db
                  .prepare(
                    'SELECT 1 FROM admin_presence WHERE chat_id=? AND generation=? AND user_id=?',
                  )
                  .get(chatId, generation, userId)
              ) {
                changed = setAdminPresence(db, state, userId, true) || changed;
              }
            }
            if (changed) bump(db, chatId);
            return changed;
          })
          .immediate(),
      );
    },
    apply(
      proof: Verification,
      observation: LifecycleObservation,
      reason: ConnectionPauseReason = 'verification_uncertain',
      pinRevision = false,
    ) {
      return connection.run((db) => {
        requireInput(!db.inTransaction);
        return db
          .transaction(() => {
            requireInput(checks.has(proof));
            checks.delete(proof);
            if (!matches(db, proof.expected)) return { status: 'stale' as const };
            const { chatId } = proof.expected;
            requireInput(
              ['confirmed', 'uncertain', 'unavailable'].includes(observation.confidence),
            );
            requireInput(['present', 'absent', 'unknown'].includes(observation.bot));
            for (const userId of [
              observation.creatorId,
              observation.inviterId,
              ...(observation.members?.ids ?? []),
              ...(observation.departedIds ?? []),
            ]) {
              if (userId == null) continue;
              compositeId(userId);
              requireInput(userId.split(':')[0] === chatId.split(':')[0]);
            }
            if (observation.creatorChanged !== undefined)
              requireInput(typeof observation.creatorChanged === 'boolean');
            if (observation.members)
              requireInput(
                typeof observation.members.complete === 'boolean' &&
                  Array.isArray(observation.members.ids),
              );
            let state = read(db, chatId);
            if (observation.confidence !== 'confirmed' || observation.bot === 'unknown') {
              if (state?.state !== 'uncertain') markUncertain(db, chatId, state, reason);
              return { status: 'uncertain' as const };
            }
            if (state?.state === 'uncertain') return { status: 'uncertain' as const };
            if (observation.bot === 'absent') {
              if (state) removeStoredChat(db, chatId);
              return { status: 'applied' as const };
            }
            if (!state) create(db, chatId, 'active');
            else bump(db, chatId);
            state = read(db, chatId)!;
            for (const userId of observation.departedIds ?? [])
              db.prepare(
                "DELETE FROM bot_admin_grants WHERE chat_id=? AND user_id=? AND basis='explicit'",
              ).run(chatId, userId);
            if (observation.members?.complete) {
              const present = new Set(observation.members.ids);
              const explicit = db
                .prepare(
                  "SELECT user_id AS userId FROM bot_admin_grants WHERE chat_id=? AND basis='explicit'",
                )
                .all(chatId) as { userId: import('../contracts/index').UserId }[];
              for (const member of explicit)
                if (!present.has(member.userId))
                  db.prepare(
                    "DELETE FROM bot_admin_grants WHERE chat_id=? AND user_id=? AND basis='explicit'",
                  ).run(chatId, member.userId);
            }
            if (observation.creatorId != null || observation.creatorChanged) {
              const next = observation.creatorId ?? null;
              db.prepare(
                "DELETE FROM bot_admin_grants WHERE chat_id=? AND basis='creator' AND (? IS NULL OR user_id<>?)",
              ).run(chatId, next, next);
              if (state.creatorId !== next)
                db.prepare(
                  'UPDATE chat_connections SET creator_id=?,creator_applied=0 WHERE chat_id=?',
                ).run(next, chatId);
            }
            if (state.inviterId === null && observation.inviterId != null)
              db.prepare(
                'UPDATE chat_connections SET inviter_id=?,inviter_applied=0 WHERE chat_id=?',
              ).run(observation.inviterId, chatId);
            installAuthorities(db, chatId);
            return { status: 'applied' as const, scope: issue(state, pinRevision) };
          })
          .immediate();
      });
    },
    ownerDecision(
      proof: Verification,
      decision: 'continue' | 'new',
      selected?: ConnectionVersion,
      reset?: { owner: UserId; code: string; event: number; now: number },
      committed?: () => void,
    ): ConnectionScope {
      return connection.run((db) => {
        requireInput(!db.inTransaction);
        return db
          .transaction(() => {
            requireInput(checks.has(proof));
            checks.delete(proof);
            if (!matches(db, proof.expected)) throw new StorageError('stale_scope');
            const { chatId } = proof.expected;
            const state = read(db, chatId);
            if (selected) {
              requireInput(
                chatId === selected.chatId &&
                  Number.isSafeInteger(selected.generation) &&
                  selected.generation > 0 &&
                  Number.isSafeInteger(selected.revision) &&
                  selected.revision >= 0,
              );
              if (
                state?.state !== 'uncertain' ||
                state.generation !== selected.generation ||
                state.revision !== selected.revision
              )
                throw new StorageError('stale_scope');
            }
            if (reset) {
              requireInput(decision === 'new' && selected);
              claimPausedReset(
                db,
                reset.owner,
                reset.code,
                selected,
                reset.event,
                reset.now,
                'confirmed',
              );
            }
            if (decision === 'new') {
              const invite =
                state &&
                (db
                  .prepare(
                    `SELECT invite_id AS messageId,invite_actor AS actorId,invite_at AS timestamp
            FROM admin_observations WHERE chat_id=? AND generation=? AND invite_revision=? AND invite_selected=0`,
                  )
                  .get(chatId, state.generation, state.revision) as
                  AdministrationInvite | null | undefined);
              if (state) removeStoredChat(db, chatId);
              create(db, chatId, 'active');
              db.prepare(
                `INSERT INTO admin_observations(chat_id,generation,opened_at,last_membership_id,invite_id,invite_actor,invite_at,invite_selected)
            VALUES (?,?,?,?,?,?,?,?)`,
              ).run(
                chatId,
                read(db, chatId)!.generation,
                Date.now(),
                invite?.messageId ?? 0,
                invite?.messageId ?? null,
                invite?.actorId ?? null,
                invite?.timestamp ?? null,
                Number(Boolean(invite)),
              );
            } else {
              requireInput(decision === 'continue' && state !== null);
              const initial =
                state.revision === 0 &&
                !db.prepare('SELECT 1 FROM chats WHERE chat_id=?').get(chatId);
              bump(db, chatId);
              db.prepare(
                "UPDATE chat_connections SET state='active',pause_reason=NULL,established=1 WHERE chat_id=?",
              ).run(chatId);
              db.prepare(
                `INSERT INTO admin_observations(chat_id,generation,opened_at) VALUES (?,?,?)
            ON CONFLICT(chat_id,generation) DO UPDATE SET opened_at=excluded.opened_at`,
              ).run(chatId, state.generation, Date.now());
              if (initial)
                db.prepare(
                  `UPDATE admin_observations SET invite_selected=1,last_membership_id=invite_id
            WHERE chat_id=? AND invite_id IS NOT NULL AND invite_revision=?`,
                ).run(chatId, state.revision);
              db.prepare(
                `UPDATE admin_observations SET invite_revision=NULL WHERE chat_id=? AND invite_selected=0`,
              ).run(chatId);
            }
            committed?.();
            return issue(read(db, chatId)!);
          })
          .immediate();
      });
    },
    ownerDelete(proof: Verification, generation: number) {
      return connection.run((db) =>
        db
          .transaction(() => {
            requireInput(checks.has(proof));
            checks.delete(proof);
            if (proof.expected.generation !== generation || !matches(db, proof.expected))
              throw new StorageError('stale_scope');
            removeStoredChat(db, proof.expected.chatId);
          })
          .immediate(),
      );
    },
    revision(scope: ConnectionScope): number {
      return this.transaction(scope, (db) => read(db, scope.chatId)!.revision);
    },
    bump,
  };
}
export type LifecycleBackend = ReturnType<typeof createLifecycleBackend>;
const backends = new WeakMap<object, LifecycleBackend>();
export function registerLifecycle(storage: object, backend: LifecycleBackend) {
  backends.set(storage, backend);
}
export function lifecycleBackend(storage: object): LifecycleBackend {
  const backend = backends.get(storage);
  if (!backend) throw new StorageError('invalid_input');
  return backend;
}
