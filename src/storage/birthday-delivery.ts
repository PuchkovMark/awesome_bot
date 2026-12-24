import { randomInt } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId, PublicationPartState } from '../contracts/index';
import { localDay, civilDay } from '../core/birthdays/calendar';
import { lifecycleBackend } from './lifecycle-store';
import {
  readChatControl,
  inQuietHours,
  claimControlMessage,
  type ControlMessageEvent,
} from './chat-control-store';
import {
  responseSlotAvailable,
  startResponse,
  finishResponse,
  type ResponseRateOutcome,
} from './response-rate-store';
import type { Storage } from './types';

export interface Schedule {
  enabledAt: number | null;
  minute: number;
  revision: number;
  nextCheck: number;
  lastMessage: number;
}
export interface Delivery {
  user: UserId;
  day: number;
  sendId: number;
  attemptedAt: number;
  receipt: string | null;
  state: 'unknown' | 'delivered';
}
export type ScheduleEdit = { enabled: boolean } | { minute: number };
function settings(db: Database, scope: ConnectionScope): Schedule {
  return (
    (db
      .prepare(
        'SELECT enabled_at AS enabledAt,minute,revision,next_check AS nextCheck,last_message AS lastMessage FROM birthday_schedules WHERE chat_id=? AND generation=?',
      )
      .get(scope.chatId, scope.generation) as Schedule | undefined) ?? {
      enabledAt: null,
      minute: 600,
      revision: 0,
      nextCheck: 0,
      lastMessage: 0,
    }
  );
}
function eligible(db: Database, scope: ConnectionScope, at: number) {
  const schedule = settings(db, scope);
  const state = readChatControl(db, scope.chatId);
  if (
    schedule.enabledAt === null ||
    schedule.enabledAt > at ||
    !state.enabled ||
    state.mode === 'silent' ||
    state.autonomousDisabled ||
    (state.pausedUntil !== null && state.pausedUntil > at) ||
    inQuietHours(state, at)
  )
    return;
  const local = localDay(at, state.timezone);
  const day = civilDay(local);
  const enabled = localDay(schedule.enabledAt, state.timezone);
  if (
    local.minute < schedule.minute ||
    (civilDay(enabled) === day && enabled.minute > schedule.minute)
  )
    return;
  const joined = db
    .prepare('SELECT created_at FROM chats WHERE chat_id=?')
    .pluck()
    .get(scope.chatId) as number | undefined;
  if (joined === undefined || civilDay(localDay(joined, state.timezone)) >= day) return;
  return { revision: schedule.revision, timezone: state.timezone, day, year: local.year };
}
export function birthdayDelivery(storage: Storage) {
  const life = lifecycleBackend(storage);
  const read = (scope: ConnectionScope) => life.transaction(scope, (db) => settings(db, scope));
  return {
    read,
    due: life.dueBirthdayChats,
    change(
      scope: ConnectionScope,
      actor: UserId,
      event: ControlMessageEvent,
      edit: ScheduleEdit,
      at: number,
    ) {
      return life.transaction(scope, (db) => {
        const old = settings(db, scope);
        if (
          event.sourceChatId !== scope.chatId ||
          event.messageId <= old.lastMessage ||
          !readChatControl(db, scope.chatId).enabled ||
          !claimControlMessage(db, scope.chatId, actor, event)
        )
          return;
        const enabledAt =
          'enabled' in edit ? (edit.enabled ? (old.enabledAt ?? at) : null) : old.enabledAt;
        const minute = 'minute' in edit ? edit.minute : old.minute;
        db.prepare(
          `INSERT INTO birthday_schedules(chat_id,generation,enabled_at,minute,revision,last_message)
 VALUES(?,?,?,?,?,?) ON CONFLICT(generation) DO UPDATE SET enabled_at=excluded.enabled_at,minute=excluded.minute,
 revision=excluded.revision,last_message=excluded.last_message,next_check=0`,
        ).run(scope.chatId, scope.generation, enabledAt, minute, old.revision + 1, event.messageId);
        return settings(db, scope);
      });
    },
    defer(scope: ConnectionScope, revision: number, now: number) {
      life.transaction(scope, (db) => {
        const time = localDay(now, readChatControl(db, scope.chatId).timezone);
        const delay = Math.min(15, 1440 - time.minute) * 60_000;
        db.prepare(
          'UPDATE birthday_schedules SET next_check=? WHERE chat_id=? AND generation=? AND revision=? AND next_check>0',
        ).run(now + delay, scope.chatId, scope.generation, revision);
      });
    },
    claim(scope: ConnectionScope, now: number) {
      return life.transaction(scope, (db) => {
        const claimed = db
          .prepare(
            'UPDATE birthday_schedules SET next_check=? WHERE chat_id=? AND generation=? AND enabled_at IS NOT NULL AND next_check<=?',
          )
          .run(now + 60_000, scope.chatId, scope.generation, now).changes;
        return claimed ? eligible(db, scope, now) : undefined;
      });
    },
    allowed(
      scope: ConnectionScope,
      expected: NonNullable<ReturnType<typeof eligible>>,
      now: number,
    ) {
      return life.transaction(scope, (db) => {
        const state = eligible(db, scope, now);
        return (
          state?.revision === expected.revision &&
          state.day === expected.day &&
          state.timezone === expected.timezone
        );
      });
    },
    history(scope: ConnectionScope, year: number) {
      return life.transaction(
        scope,
        (db) =>
          db
            .prepare(
              `SELECT user_id AS user,local_day AS day,send_id AS sendId,attempted_at AS attemptedAt,receipt,state
 FROM birthday_deliveries WHERE chat_id=? AND generation=? AND year=? ORDER BY rowid`,
            )
            .all(scope.chatId, scope.generation, year) as Delivery[],
      );
    },
    part(
      scope: ConnectionScope,
      year: number,
      day: number,
      users: readonly UserId[],
      current: () => boolean,
      rate: number,
      clock: () => number,
      previous?: Delivery,
    ) {
      const sendId = previous?.sendId ?? randomInt(1, 0x80000000);
      const key = 'birthday:' + sendId;
      let started = false;
      const part: PublicationPartState = {
        sendId,
        attemptedAt: previous?.attemptedAt ?? null,
        receipt: previous?.receipt ?? null,
        attempted() {
          if (previous || !current()) throw Error('birthday_cancelled');
          if (started) return;
          life.transaction(scope, (db) => {
            const now = clock();
            if (!current() || !users.length || !responseSlotAvailable(db, scope, rate, now))
              throw Error('birthday_cancelled');
            const insert =
              db.prepare(`INSERT INTO birthday_deliveries(chat_id,generation,user_id,year,local_day,send_id,attempted_at,state)
 VALUES(?,?,?,?,?,?,?,'unknown')`);
            for (const user of users)
              insert.run(scope.chatId, scope.generation, user, year, day, sendId, now);
            startResponse(db, scope, key, now);
          });
          started = true;
        },
        received(id) {
          if (!started && !previous) return;
          life.transaction(scope, (db) =>
            db
              .prepare(
                'UPDATE birthday_deliveries SET receipt=? WHERE generation=? AND send_id=? AND receipt IS NULL',
              )
              .run(id, scope.generation, sendId),
          );
        },
      };
      return {
        part,
        finish(outcome: ResponseRateOutcome) {
          if (!started && !previous) return;
          life.transaction(scope, (db) => {
            if (outcome === 'delivered')
              db.prepare(
                "UPDATE birthday_deliveries SET state='delivered' WHERE generation=? AND send_id=? AND receipt IS NOT NULL",
              ).run(scope.generation, sendId);
            else if (outcome === 'failed' && !previous)
              db.prepare(
                "DELETE FROM birthday_deliveries WHERE generation=? AND send_id=? AND receipt IS NULL AND state='unknown'",
              ).run(scope.generation, sendId);
            if (started) finishResponse(db, scope, key, outcome);
          });
        },
      };
    },
  };
}
