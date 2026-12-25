import { questionnaireFields } from './questionnaire-fields';
import { createHash, randomBytes } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import { lifecycleBackend } from './lifecycle-store';
import { chatKind } from './connection-scope';
import type { Storage } from './types';
import { isQuestionnaireMember } from './questionnaire-input';
import { profileAdmitted } from './personal-data-store';
import { readDeparture } from './participant-departures';
import { drawingPhotos, drawingLifetime, visibleDrawings } from './drawing-archive';
import { recordQuestionnaireChange, readQuestionnaireChange } from './questionnaire-operations';

interface Choice {
  code: string;
  signature: string;
  command: string;
  source_timestamp: number;
  photo_ref: string | null;
  drawing_id: number | null;
  expires_at: number;
  created_at: number;
}
interface Subject {
  scope: ConnectionScope;
  user: UserId;
}
type Source = { drawing: number } | { reference: string } | { remove: true };
const subject = 'chat_id=? AND generation=? AND user_id=?';
const params = ({ scope, user }: Subject) => [scope.chatId, scope.generation, user] as const;
function owner(db: Database, target: Subject, now: number) {
  const { scope, user } = target;
  if (
    !db
      .prepare(
        "SELECT 1 FROM chat_connections c JOIN chats s USING(chat_id) WHERE c.chat_id=? AND c.generation=? AND c.state='active' AND s.enabled=1",
      )
      .get(scope.chatId, scope.generation) ||
    chatKind(scope) !== 'group' ||
    !profileAdmitted(db, scope, user, now, 'write') ||
    !isQuestionnaireMember(db, scope, user)
  )
    return;
  const manual = db
    .prepare(
      `SELECT q.attempt,q.state,q.template,q.answers,q.source_id
    FROM questionnaire_progress q WHERE q.chat_id=? AND q.generation=? AND q.user_id=?`,
    )
    .get(...params(target)) as { attempt: string; state: string } | undefined;
  if (manual && !['active', 'paused', 'completed'].includes(manual.state)) return;
  // Редактирование отдельного ответа не меняет номер ручной попытки.
  const { submitted, revisions } = questionnaireFields(db, scope, user, now, 0);
  const submittedFact = manual ? null : (submitted[0] ?? null);
  if (!manual && submittedFact === null) return;
  const picture = db
    .prepare(
      `SELECT revision,image IS NOT NULL AS attached FROM questionnaire_pictures
    WHERE chat_id=? AND generation=? AND user_id=?`,
    )
    .get(...params(target)) as { revision: string; attached: number } | undefined;
  const row = {
    ...(manual ?? { attempt: null }),
    submitted,
    revisions,
    revision: picture?.revision ?? null,
    attached: picture?.attached ?? 0,
  };
  const signature = createHash('sha256')
    .update(JSON.stringify([row, readDeparture(db, scope, user)?.revision]))
    .digest('hex');
  return {
    signature,
    submittedFact,
    attempt: row.attempt,
    revision: row.revision,
    attached: !!row.attached,
  };
}
function query(target: Subject, now: number) {
  return { actor: target.user, author: target.user, from: now - drawingLifetime + 1, through: now };
}
function choice(db: Database, target: Subject, code: string, now: number) {
  const row = db
    .prepare(
      'SELECT * FROM questionnaire_picture_choices WHERE ' +
        subject +
        ' AND code=? AND created_at<=? AND expires_at>?',
    )
    .get(...params(target), code, now, now) as Choice | undefined;
  if (!row || owner(db, target, now)?.signature !== row.signature) return;
  if (
    row.drawing_id !== null &&
    !visibleDrawings(db, target.scope, query(target, now), now)?.rows.some(
      (work) => work.id === row.drawing_id,
    )
  )
    return;
  return row;
}
function attachment(db: Database, target: Subject, command: string, at: number, now: number) {
  const view = owner(db, target, now);
  if (
    !view ||
    at > now + 60000 ||
    at + 900000 <= now ||
    !profileAdmitted(db, target.scope, target.user, at, 'write')
  )
    return;
  const id = db
    .prepare(
      `SELECT id FROM personal_visible_messages m WHERE chat_id=? AND user_id=? AND platform_message_id=? AND timestamp=?
 AND role='user' AND sender_bot=0 AND attachment_count=1 AND forwarded_sources IS NULL
 AND NOT EXISTS (SELECT 1 FROM questionnaire_picture_choices WHERE ${subject} AND CAST(command AS INTEGER)>=CAST(? AS INTEGER))`,
    )
    .pluck()
    .get(target.scope.chatId, target.user, command, at, ...params(target), command);
  if (typeof id !== 'number' || readQuestionnaireChange(db, target.scope, id, 'picture')) return;
  return { id, signature: view.signature };
}
export function questionnairePictureStore(storage: Storage) {
  const life = lifecycleBackend(storage);
  return {
    attachment(target: Subject, command: string, at: number, now: number) {
      return life.transaction(target.scope, (db) => attachment(db, target, command, at, now));
    },
    drawings(target: Subject, reply: string, now: number) {
      return life.transaction(target.scope, (db) => {
        if (!owner(db, target, now)) return [];
        const answer = db
          .prepare(
            "SELECT id,attachment_count AS count FROM context_visible_messages WHERE chat_id=? AND role='assistant' AND platform_message_id=?",
          )
          .get(target.scope.chatId, reply) as { id: number; count: number } | undefined;
        if (!answer || !Number.isInteger(answer.count) || answer.count < 1 || answer.count > 3)
          return [];
        const own =
          visibleDrawings(db, target.scope, { ...query(target, now), reply: answer.id }, now)
            ?.rows ?? [];
        const indexes = new Array<number | undefined>(answer.count);
        const find = db
          .prepare('SELECT position FROM drawing_publications WHERE answer_id=? AND drawing_id=?')
          .pluck();
        for (const row of own) {
          const position = find.get(answer.id, row.id);
          if (typeof position === 'number' && position <= answer.count)
            indexes[position - 1] = row.id;
        }
        return indexes;
      });
    },
    offer(target: Subject, source: Source, command: string, at: number, now: number) {
      return life.transaction(target.scope, (db) => {
        const current = owner(db, target, now);
        if (
          !current ||
          at > now + 60000 ||
          at + 900000 <= now ||
          !profileAdmitted(db, target.scope, target.user, at, 'write')
        )
          return;
        if ('remove' in source && !current.attached) return;
        if (
          'drawing' in source &&
          !visibleDrawings(db, target.scope, query(target, now), now)?.rows.some(
            (work) => work.id === source.drawing,
          )
        )
          return;
        if ('reference' in source && !source.reference) return;
        const code = randomBytes(8).toString('hex');
        const changed = db
          .prepare(
            `INSERT INTO questionnaire_picture_choices(chat_id,generation,user_id,attempt,submitted_fact,code,signature,created_at,expires_at,command,source_timestamp,photo_ref,drawing_id)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(chat_id,generation,user_id) DO UPDATE SET attempt=excluded.attempt,submitted_fact=excluded.submitted_fact,code=excluded.code,signature=excluded.signature,created_at=excluded.created_at,expires_at=excluded.expires_at,command=excluded.command,source_timestamp=excluded.source_timestamp,photo_ref=excluded.photo_ref,drawing_id=excluded.drawing_id
 WHERE CAST(excluded.command AS INTEGER)>CAST(command AS INTEGER)`,
          )
          .run(
            ...params(target),
            current.attempt,
            current.submittedFact,
            code,
            current.signature,
            now,
            now + 900000,
            command,
            at,
            'reference' in source ? source.reference : null,
            'drawing' in source ? source.drawing : null,
          );
        return changed.changes ? code : undefined;
      });
    },
    pending(target: Subject, code: string, now: number) {
      return life.transaction(target.scope, (db) => choice(db, target, code, now));
    },
    drawing(target: Subject, code: string, now: number) {
      return life.transaction(target.scope, (db) => {
        const row = choice(db, target, code, now);
        if (!row?.drawing_id) return;
        return drawingPhotos(db, target.scope, query(target, now), [row.drawing_id], now)?.[0];
      });
    },
    commit(
      target: Subject,
      code: string,
      bytes: Buffer | undefined,
      now: number,
      direct?: { signature: string; id: number; command: string; at: number },
    ) {
      return life.transaction(target.scope, (db) => {
        const view = owner(db, target, now);
        if (!view) return;
        if (view.revision === code) return 'duplicate' as const;
        let remove = false;
        if (direct) {
          const source = attachment(db, target, direct.command, direct.at, now);
          if (!source || source.id !== direct.id || source.signature !== direct.signature) return;
        } else {
          const item = choice(db, target, code, now);
          if (!item) return;
          remove = item.photo_ref === null && item.drawing_id === null;
        }
        if (remove ? bytes !== undefined : !bytes?.length || bytes.length > 2097152) return;
        db.prepare(
          `INSERT INTO questionnaire_pictures(chat_id,generation,user_id,attempt,submitted_fact,revision,changed_at,image) VALUES(?,?,?,?,?,?,?,?)
 ON CONFLICT(chat_id,generation,user_id) DO UPDATE SET attempt=excluded.attempt,submitted_fact=excluded.submitted_fact,revision=excluded.revision,changed_at=excluded.changed_at,image=excluded.image`,
        ).run(...params(target), view.attempt, view.submittedFact, code, now, bytes ?? null);
        db.prepare('DELETE FROM questionnaire_picture_choices WHERE ' + subject).run(
          ...params(target),
        );
        if (direct)
          recordQuestionnaireChange(db, target.scope, {
            request: direct.id,
            source: direct.id,
            action: 'picture',
            recorded: 1,
            partial: false,
          });
        return remove ? ('removed' as const) : ('saved' as const);
      });
    },
    current(target: Subject, code: string, now: number) {
      return life.transaction(target.scope, (db) => owner(db, target, now)?.revision === code);
    },
  };
}
