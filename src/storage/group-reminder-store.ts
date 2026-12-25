import { chatKind } from './connection-scope';
import { requireInput } from './validation';
import { StorageError } from './errors';
import { randomInt } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ChatId, ConnectionScope, UserId } from '../contracts/index';
import type { Connection } from './connection';
import type { LifecycleBackend } from './lifecycle-store';
import type { ReminderDraft, ReminderFields } from '../core/reminders/fields';
import { responseSlotAvailable, startResponse, finishResponse } from './response-rate-store';

interface GroupRow {
  id: number;
  chat_id: ChatId;
  generation: number;
  author_id: UserId;
  origin_at: number;
  text: string;
  draft: string | null;
  state: 'draft' | 'pending' | 'sending' | 'unknown' | 'delivered' | 'cancelled' | 'missed';
  expires_at: number | null;
  due_at: number | null;
  timezone: string | null;
  send_id: number;
  attempted_at: number | null;
  wording_attempts: number;
  wording_retry_at: number | null;
  receipt: string | null;
  personal_reply: string | null;
  request_digest: string | null;
  reply_sources: string | null;
}
export interface ReminderSource {
  readonly messageId: string;
  readonly digest: string;
}
interface Destination {
  readonly origin_event: string;
  readonly origin_at: number;
  readonly request_digest: string;
  readonly data: string;
}
export type DestinationData =
  { text: string; draft: ReminderDraft } | { text: string; dueAt: number; timezone: string };
export function createGroupReminderStore(
  connection: Connection,
  lifecycle: LifecycleBackend,
  limits: {
    checkLength(text: string): void;
    reserveSlot(db: Database, user: UserId, now: number): void;
    grace: number;
    retention: number;
  },
) {
  const writer = <T>(f: (db: Database) => T) =>
    connection.run((db) => db.transaction(() => f(db)).immediate());
  const select = (db: Database, id: number) =>
    db.prepare('SELECT * FROM group_reminders WHERE id=?').get(id) as GroupRow | undefined;
  function finish(
    db: Database,
    row: GroupRow,
    state: 'delivered' | 'unknown' | 'cancelled' | 'missed',
    now: number,
  ) {
    db.prepare(
      'UPDATE group_reminders SET state=?,text=NULL,draft=NULL,reply_sources=NULL,wording_retry_at=NULL,finished_at=? WHERE id=?',
    ).run(state, now, row.id);
    finishResponse(
      db,
      { chatId: row.chat_id, generation: row.generation },
      'group-reminder-' + row.id,
      state === 'delivered' ? 'delivered' : state === 'unknown' ? 'unknown' : 'failed',
    );
  }
  return {
    offer(
      scope: ConnectionScope,
      author: UserId,
      event: string,
      originAt: number,
      digest: string,
      fields: DestinationData,
      now: number,
    ) {
      return writer((db) => {
        lifecycle.assertScope(db, scope);
        limits.checkLength(fields.text);
        if (
          db
            .prepare(
              'SELECT 1 FROM reminder_destinations WHERE chat_id=? AND generation=? AND origin_event=?',
            )
            .get(scope.chatId, scope.generation, event)
        )
          return false;
        db.prepare(
          'UPDATE reminder_destinations SET data=NULL,prompt=NULL WHERE chat_id=? AND generation=? AND author_id=?',
        ).run(scope.chatId, scope.generation, author);
        return (
          db
            .prepare(
              'INSERT INTO reminder_destinations(chat_id,generation,author_id,origin_event,origin_at,request_digest,data,expires_at) VALUES(?,?,?,?,?,?,?,?)',
            )
            .run(
              scope.chatId,
              scope.generation,
              author,
              event,
              originAt,
              digest,
              JSON.stringify(fields),
              now + limits.grace,
            ).changes === 1
        );
      });
    },
    prompt(scope: ConnectionScope, event: string, prompt: string, now: number) {
      return lifecycle.transaction(
        scope,
        (db) =>
          db
            .prepare(
              'UPDATE reminder_destinations SET prompt=? WHERE chat_id=? AND generation=? AND origin_event=? AND expires_at>? AND data IS NOT NULL AND prompt IS NULL',
            )
            .run(prompt, scope.chatId, scope.generation, event, now).changes === 1,
      );
    },
    destination(scope: ConnectionScope, author: UserId, prompt: string, now: number) {
      return lifecycle.transaction(scope, (db) => {
        const row = db
          .prepare(
            'SELECT * FROM reminder_destinations WHERE chat_id=? AND generation=? AND author_id=? AND prompt=? AND expires_at>? AND data IS NOT NULL',
          )
          .get(scope.chatId, scope.generation, author, prompt, now) as Destination | undefined;
        if (!row) return;
        const fields = JSON.parse(row.data) as DestinationData & {
          replies?: readonly ReminderSource[];
        };
        return { ...row, fields, replies: fields.replies ?? [] };
      });
    },
    scheduled(actor: UserId, now: number, target?: Pick<ConnectionScope, 'chatId' | 'generation'>) {
      return connection.run(
        (db) =>
          db
            .prepare(
              `SELECT r.*,s.title,c.revision AS connectionRevision FROM group_reminders r JOIN chat_connections c USING(chat_id,generation) LEFT JOIN chats s USING(chat_id)
 WHERE c.state='active' AND coalesce(s.enabled,1)=1
 AND (r.state!='draft' OR (r.author_id=@actor AND r.expires_at>@now))
 AND (r.finished_at IS NULL OR r.finished_at>@cutoff)
 AND ${target ? 'r.chat_id=@chatId AND r.generation=@generation AND r.personal_reply IS NULL' : 'r.author_id=@actor'} ORDER BY r.id`,
            )
            .all({
              actor,
              now,
              cutoff: now - limits.retention,
              chatId: target?.chatId ?? '',
              generation: target?.generation ?? 0,
            }) as (GroupRow & { title: string | null; connectionRevision: number })[],
      );
    },
    cancelBroadcast(scope: ConnectionScope, id: number, now: number) {
      return writer((db) => {
        lifecycle.assertScope(db, scope);
        const row = select(db, id);
        if (
          !row ||
          row.chat_id !== scope.chatId ||
          row.generation !== scope.generation ||
          row.personal_reply !== null ||
          row.state !== 'pending' ||
          row.attempted_at !== null
        )
          return false;
        finish(db, row, 'cancelled', now);
        return true;
      });
    },
    cancelLocal(scope: ConnectionScope, author: UserId, id: number, now: number) {
      return writer((db) => {
        lifecycle.assertScope(db, scope);
        const row = select(db, id);
        if (
          !row?.personal_reply ||
          row.chat_id !== scope.chatId ||
          row.generation !== scope.generation ||
          row.author_id !== author ||
          row.state !== 'pending'
        )
          return false;
        finish(db, row, 'cancelled', now);
        return true;
      });
    },
    revise(
      scope: ConnectionScope,
      author: UserId,
      prompt: string,
      fields: (DestinationData & { replies: readonly ReminderSource[] }) | undefined,
      now: number,
    ) {
      return lifecycle.transaction(
        scope,
        (db) =>
          db
            .prepare(
              'UPDATE reminder_destinations SET prompt=NULL,data=? WHERE chat_id=? AND generation=? AND author_id=? AND prompt=? AND expires_at>? AND data IS NOT NULL',
            )
            .run(
              fields ? JSON.stringify(fields) : null,
              scope.chatId,
              scope.generation,
              author,
              prompt,
              now,
            ).changes === 1,
      );
    },
    draft(scope: ConnectionScope, author: UserId, id: number, now: number) {
      return lifecycle.transaction(scope, (db) => {
        const row = select(db, id);
        if (
          row?.state !== 'draft' ||
          row.chat_id !== scope.chatId ||
          row.generation !== scope.generation ||
          row.author_id !== author ||
          row.expires_at! <= now
        )
          return;
        return {
          id,
          originAt: row.origin_at,
          text: row.text,
          draft: JSON.parse(row.draft!) as ReminderDraft,
          revision: row.draft,
        };
      });
    },
    save(
      scope: ConnectionScope,
      author: UserId,
      event: string,
      originAt: number,
      fields: ReminderFields,
      now: number,
      rate: number,
      previous?: { id: number; revision: string | null },
      destination?: { prompt: string; digest: string; replies: readonly ReminderSource[] },
    ) {
      return writer((db) => {
        lifecycle.assertScope(db, scope);
        requireInput(
          chatKind(scope) === 'group' && scope.chatId.split(':')[0] === author.split(':')[0],
        );
        const replay = db
          .prepare(
            'SELECT reminder_id FROM group_reminder_inputs WHERE chat_id=? AND generation=? AND event=?',
          )
          .pluck()
          .get(scope.chatId, scope.generation, event) as number | undefined;
        if (replay) return { kind: 'replay' } as const;
        limits.checkLength(fields.text);
        if (
          destination &&
          ('draft' in fields ||
            previous ||
            !db
              .prepare(
                'UPDATE reminder_destinations SET data=NULL,prompt=NULL WHERE chat_id=? AND generation=? AND author_id=? AND origin_event=? AND request_digest=? AND prompt=? AND data IS NOT NULL AND expires_at>?',
              )
              .run(
                scope.chatId,
                scope.generation,
                author,
                event,
                destination.digest,
                destination.prompt,
                now,
              ).changes)
        )
          return;
        let id;
        if (previous) {
          const row = select(db, previous.id);
          if (
            row?.state !== 'draft' ||
            row.chat_id !== scope.chatId ||
            row.generation !== scope.generation ||
            row.author_id !== author ||
            row.expires_at! <= now ||
            row.draft !== previous.revision
          )
            return;
          id = row.id;
        } else {
          limits.reserveSlot(db, author, now);
          id = Number(
            db
              .prepare(
                `INSERT INTO group_reminders(chat_id,generation,author_id,origin_event,origin_at,state,expires_at,send_id)
            VALUES(?,?,?,?,?,'draft',?,?)`,
              )
              .run(
                scope.chatId,
                scope.generation,
                author,
                event,
                originAt,
                now + limits.grace,
                randomInt(1, 2147483648),
              ).lastInsertRowid,
          );
        }
        if (!responseSlotAvailable(db, scope, rate, now)) throw new GroupReminderRateLimit();
        if (destination)
          db.prepare(
            'UPDATE group_reminders SET personal_reply=?,request_digest=?,reply_sources=? WHERE id=?',
          ).run(event, destination.digest, JSON.stringify(destination.replies), id);
        const draft = 'draft' in fields;
        db.prepare(
          'UPDATE group_reminders SET state=?,text=?,draft=?,due_at=?,timezone=? WHERE id=?',
        ).run(
          draft ? 'draft' : 'pending',
          fields.text.trim(),
          draft ? JSON.stringify(fields.draft) : null,
          draft ? null : fields.dueAt,
          draft ? null : fields.timezone,
          id,
        );
        db.prepare('INSERT INTO group_reminder_inputs VALUES(?,?,?,?)').run(
          scope.chatId,
          scope.generation,
          event,
          id,
        );
        return { kind: 'saved', id } as const;
      });
    },
    next(now: number) {
      return writer((db) => {
        db.prepare('DELETE FROM reminder_destinations WHERE expires_at<=?').run(now);
        db.prepare(
          "DELETE FROM group_reminders WHERE (state='draft' AND expires_at<=?) OR finished_at<=?",
        ).run(now, now - limits.retention);
        const row = db
          .prepare(
            `SELECT r.* FROM group_reminders r JOIN chat_connections c USING(chat_id,generation)
          WHERE (c.state='active' OR r.due_at<@expiredBefore) AND
           ((r.state='pending' AND r.due_at<=@now AND
             (r.wording_attempts=0 OR r.wording_retry_at<=@now OR r.due_at<@expiredBefore))
            OR (r.state='sending' AND r.attempted_at<=@checkBefore)) ORDER BY r.due_at,r.id LIMIT 1`,
          )
          .get({ now, expiredBefore: now - limits.grace, checkBefore: now - 90_000 }) as
          GroupRow | undefined;
        if (!row) return;
        const replies = row.reply_sources
          ? (JSON.parse(row.reply_sources) as ReminderSource[])
          : [];
        return { ...row, replies };
      });
    },
    // Состояние pending с занятой попыткой не выдаётся параллельному исполнителю.
    // Право на вторую попытку появляется только после подтверждённого сбоя.
    claimWording(scope: ConnectionScope, expected: GroupRow, now: number, rate: number) {
      return writer((db) => {
        lifecycle.assertScope(db, scope);
        const row = select(db, expected.id);
        if (
          row?.state !== 'pending' ||
          row.personal_reply ||
          row.chat_id !== scope.chatId ||
          row.generation !== scope.generation ||
          row.due_at! > now ||
          row.wording_attempts !== expected.wording_attempts ||
          (row.wording_attempts > 0 &&
            (row.wording_retry_at === null || row.wording_retry_at > now))
        )
          return;
        if (row.due_at! + limits.grace < now || !responseSlotAvailable(db, scope, rate, now)) {
          finish(db, row, 'missed', now);
          return;
        }
        db.prepare(
          'UPDATE group_reminders SET wording_attempts=wording_attempts+1,wording_retry_at=NULL WHERE id=?',
        ).run(row.id);
        return { ...row, wording_attempts: row.wording_attempts + 1, wording_retry_at: null };
      });
    },
    retryWording(row: GroupRow, now: number) {
      const deadline = row.due_at! + limits.grace;
      if (row.wording_attempts !== 1 || now > deadline) return false;
      return writer(
        (db) =>
          db
            .prepare(
              `UPDATE group_reminders SET wording_retry_at=?
        WHERE id=? AND state='pending' AND personal_reply IS NULL AND attempted_at IS NULL
        AND wording_attempts=1 AND wording_retry_at IS NULL`,
            )
            .run(Math.min(now + 15_000, deadline), row.id).changes === 1,
      );
    },
    start(scope: ConnectionScope, expected: GroupRow, now: number, rate: number) {
      return writer((db) => {
        lifecycle.assertScope(db, scope);
        const id = expected.id;
        const row = select(db, id);
        if (
          row?.state !== 'pending' ||
          row.wording_attempts !== expected.wording_attempts ||
          row.wording_retry_at !== null ||
          (!row.personal_reply && !row.wording_attempts) ||
          row.chat_id !== scope.chatId ||
          row.generation !== scope.generation ||
          row.due_at! > now ||
          row.due_at! + limits.grace < now ||
          !responseSlotAvailable(db, scope, rate, now)
        )
          return false;
        db.prepare("UPDATE group_reminders SET state='sending',attempted_at=? WHERE id=?").run(
          now,
          id,
        );
        startResponse(db, scope, 'group-reminder-' + id, now);
        return true;
      });
    },
    receipt(id: number, receipt: string) {
      connection.run((db) =>
        db
          .prepare("UPDATE group_reminders SET receipt=? WHERE id=? AND state='sending'")
          .run(receipt, id),
      );
    },
    finish(
      row: GroupRow,
      state: 'delivered' | 'cancelled' | 'missed' | 'unknown',
      now: number,
      expected: GroupRow['state'],
    ) {
      writer((db) => {
        const saved = select(db, row.id);
        if (
          saved?.state === expected &&
          saved.wording_attempts === row.wording_attempts &&
          saved.wording_retry_at === row.wording_retry_at
        )
          finish(db, row, state, now);
      });
    },
  };
}

export class GroupReminderRateLimit extends StorageError {
  constructor() {
    super('limit_exceeded');
  }
}
