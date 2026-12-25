import { ownSubmission } from '../core/questionnaire/form-lines';
import type { ConnectionScope, UserId } from '../contracts/index';
import type { Database } from 'better-sqlite3';
import type { QuestionnaireRevision } from '../contracts/questionnaire';
import type { LifecycleBackend } from './lifecycle-store';
import { chatKind } from './connection-scope';
import type {
  FactSourceKind,
  FactVisibility,
  OwnProfileFact,
  ProfileFactChange,
  ProfileFactInput,
  ProfileFactWriteResult,
} from './participant-types';
import { historyBounds } from './history-retention-store';
import { interestKey, ownInterestRestriction, selectOwnProfile } from './profile-fact-selection';
import { questionnaireFieldPrefix } from './questionnaire-types';
import { readQuestionnaireChange, recordQuestionnaireChange } from './questionnaire-operations';
import type {
  ProfileCommandChange,
  ProfileCommandEvent,
  ProfileCommandEditResult,
} from './profile-command-types';
import { inferenceAllowed, rememberInferenceRejection } from './profile-inference-rejection';
import { profileAdmitted } from './personal-data-store';
import { compositeId, object, requireInput } from './validation';
import type { Storage } from './types';
import { isSaveSubmittedQuestionnaire } from '../core/questionnaire/text';
import { matchesQuestionList, type SubmittedField } from '../core/questionnaire/submitted-form';

function validate(change: ProfileFactChange) {
  if (change?.kind === 'withdraw') {
    object(change, ['kind', 'interest']);
    return { fieldKey: 'interest', interest: interestKey(change.interest), value: '' };
  }
  requireInput(change?.kind === 'set' || change?.kind === 'visibility');
  const { fieldKey } = change;
  requireInput(
    typeof fieldKey === 'string' &&
      fieldKey.trim() === fieldKey &&
      fieldKey !== '' &&
      !fieldKey.includes('\0'),
  );
  if (change.kind === 'set') {
    object(change, ['kind', 'fieldKey', 'value', 'reliability', 'sourceNote']);
    requireInput(typeof change.value === 'string' && !!change.value.trim());
    requireInput(['unknown', 'unverified', 'confirmed'].includes(change.reliability));
    requireInput(change.sourceNote === undefined || typeof change.sourceNote === 'string');
    return {
      fieldKey,
      interest: fieldKey === 'interest' ? interestKey(change.value) : '',
      value: change.value,
    };
  }
  object(change, ['kind', 'fieldKey', 'visibility', 'interest']);
  requireInput(['chat', 'bot', 'unknown'].includes(change.visibility));
  requireInput((fieldKey === 'interest') === (change.interest !== undefined));
  return {
    fieldKey,
    interest: change.interest === undefined ? '' : interestKey(change.interest),
    value: '',
  };
}

function eventKey(messageId: string) {
  return /^[1-9]\d{0,15}$/u.test(messageId) ? '0:' + messageId.padStart(16, '0') : '1:' + messageId;
}

type Origin = {
  readonly messageId: string;
  readonly userId: UserId;
  readonly at: number;
  readonly text: string;
};

function ensureProfile(
  db: Database,
  chatId: ConnectionScope['chatId'],
  userId: UserId,
  seenAt: number,
  now: number,
) {
  db.prepare(
    `INSERT INTO chat_participants(chat_id,user_id,role,status,last_seen_at)
    VALUES(?,?,'unknown','unknown',?) ON CONFLICT DO NOTHING`,
  ).run(chatId, userId, seenAt);
  db.prepare(
    `INSERT INTO participant_profiles(chat_id,user_id,created_at,updated_at)
    VALUES(?,?,?,?) ON CONFLICT DO NOTHING`,
  ).run(chatId, userId, now, now);
}

export function recordQuestionnaireFacts(
  db: Database,
  scope: ConnectionScope,
  attempt: string,
  template: QuestionnaireRevision,
  source: Origin,
  answers: Readonly<Record<string, string>>,
  now: number,
) {
  requireInput(db.inTransaction);
  const { chatId, generation } = scope;
  const { userId, messageId, at } = source;
  const group = chatKind(scope) === 'group';
  const { key, revision } = template.ref;
  if (!Object.keys(answers).length) return;
  ensureProfile(db, chatId, userId, at, now);
  const fact = db.prepare(
    `INSERT INTO profile_facts(chat_id,user_id,field_key,value,source_kind,source_user_id,
    source_message_id,reliability,visibility,created_at,updated_at,generation,source_at,event_key,questionnaire_public_attempt)
    VALUES(?,?,?,?,'self',?,?,'confirmed',?,?,?,?,?,?,?)`,
  );
  const bind = db.prepare('INSERT INTO questionnaire_answer_facts VALUES(?,?,?,?,?,?,?,?,?,?)');
  for (const { position, text } of template.questions) {
    if (!Object.hasOwn(answers, position)) continue;
    const fieldKey = questionnaireFieldPrefix + JSON.stringify([key, revision, position]);
    const { lastInsertRowid } = fact.run(
      chatId,
      userId,
      fieldKey,
      answers[position],
      userId,
      messageId,
      group ? 'chat' : 'bot',
      now,
      now,
      generation,
      at,
      questionnaireFieldPrefix + attempt,
      group ? attempt : null,
    );
    bind.run(
      chatId,
      generation,
      userId,
      attempt,
      key,
      revision,
      position,
      text,
      fieldKey,
      lastInsertRowid,
    );
  }
  db.prepare(
    'UPDATE participant_profiles SET updated_at=max(updated_at,?) WHERE chat_id=? AND user_id=?',
  ).run(now, chatId, userId);
}

function origin(
  db: Database,
  scope: ConnectionScope,
  messageId: number,
  inferred: boolean,
  now: number,
): Origin | undefined {
  const bounds = historyBounds(db, scope.chatId, now);
  return db
    .prepare(
      `SELECT platform_message_id AS messageId, user_id AS userId, timestamp AS at, text
    FROM context_visible_messages WHERE chat_id=? AND id=? AND id>? AND timestamp>?
      AND role='user' AND sender_bot=0 AND (?=0 OR purpose='conversation')`,
    )
    .get(
      scope.chatId,
      messageId,
      bounds.clearedThrough,
      bounds.expiredThrough,
      Number(inferred),
    ) as Origin | undefined;
}

function writePrivateFact(
  db: Database,
  scope: ConnectionScope,
  actor: UserId,
  fact: OwnProfileFact,
  change: ProfileCommandChange,
  event: ProfileCommandEvent,
  now: number,
): ProfileCommandEditResult {
  requireInput(event.scope.chatId === actor && db.inTransaction);
  if (change.kind !== 'reject' && fact.question !== undefined) return 'questionnaire';
  return writeProfileEdit(db, scope, actor, fact, change, event, now);
}

function writeProfileEdit(
  db: Database,
  scope: ConnectionScope,
  actor: UserId,
  fact: OwnProfileFact,
  change: ProfileCommandChange,
  event: ProfileCommandEvent,
  now: number,
  publicAttempt?: string,
): ProfileCommandEditResult {
  if (change.kind === 'reject') {
    if (fact.sourceKind !== 'inferred') return 'not_inferred';
    db.prepare('INSERT INTO profile_fact_rejections(fact_id,rejected_at) VALUES(?,?)').run(
      fact.factId,
      now,
    );
    rememberInferenceRejection(db, scope, actor, fact, now);
    return 'applied';
  }

  const nextInterest =
    change.kind === 'correct' && fact.fieldKey === 'interest'
      ? interestKey(change.value)
      : fact.interest;
  const moves = nextInterest !== fact.interest;
  if (
    moves &&
    selectOwnProfile(db, scope, actor, now).some(
      (row) => row.fieldKey === 'interest' && row.interest === nextInterest,
    )
  )
    return 'conflict';
  const insert = db.prepare(`INSERT INTO profile_facts(
    chat_id,user_id,field_key,value,source_kind,source_user_id,source_message_id,source_note,
    reliability,visibility,created_at,updated_at,generation,source_at,event_key,interest_key,change_kind,questionnaire_public_attempt
  ) VALUES (?,?,?,?,'self',?,?,NULL,?,?,?,?,?,?,?,?,?,?)`);
  const eventKey =
    (publicAttempt ? '2:questionnaire:' : '2:profile:') +
    String(event.scope.generation).padStart(16, '0') +
    ':' +
    event.messageId.padStart(16, '0');
  const newest = db
    .prepare(
      `SELECT max(source_at) FROM profile_facts
    WHERE chat_id=? AND generation=? AND user_id=? AND field_key=? AND interest_key IN (?,?)`,
    )
    .pluck()
    .get(scope.chatId, scope.generation, actor, fact.fieldKey, fact.interest, nextInterest) as
    number | null;
  // Даже при одинаковой отметке UTC действие должно идти после показанного состояния.
  const sourceAt = newest === null ? now : Math.max(now, newest + 1);
  const write = (
    kind: 'set' | 'visibility' | 'withdraw',
    interest: string,
    value: string,
    visibility: FactVisibility,
  ) =>
    insert.run(
      scope.chatId,
      actor,
      fact.fieldKey,
      value,
      actor,
      publicAttempt ? event.messageId : null,
      kind === 'set' ? 'confirmed' : 'unknown',
      visibility,
      now,
      now,
      scope.generation,
      sourceAt,
      eventKey,
      interest,
      kind,
      publicAttempt ?? null,
    );
  if (change.kind === 'hide') write('visibility', fact.interest, '', 'bot');
  else {
    if (moves) {
      const destination = ownInterestRestriction(db, scope, actor, nextInterest, now);
      const visibility =
        fact.visibility === 'unknown' || destination === 'unknown'
          ? 'unknown'
          : fact.visibility === 'bot' || destination === 'bot'
            ? 'bot'
            : 'chat';
      write('withdraw', fact.interest, '', fact.visibility);
      write('visibility', nextInterest, '', visibility);
    }
    const update = write(
      'set',
      nextInterest,
      change.value,
      publicAttempt ? 'chat' : fact.visibility,
    );
    // Исправление продолжает уже подтверждённое поле той же готовой анкеты.
    db.prepare(
      'INSERT INTO submitted_questionnaire_fields SELECT ? FROM submitted_questionnaire_fields WHERE fact_id=?',
    ).run(update.lastInsertRowid, fact.factId);
  }
  db.prepare(
    'UPDATE participant_profiles SET updated_at=max(updated_at,?) WHERE chat_id=? AND user_id=?',
  ).run(now, scope.chatId, actor);
  return 'applied';
}

export function editSubmittedAnswer(
  db: Database,
  scope: ConnectionScope,
  actor: UserId,
  fact: OwnProfileFact,
  value: string,
  event: ProfileCommandEvent,
  now: number,
) {
  requireInput(db.inTransaction && chatKind(scope) === 'group');
  return (
    writeProfileEdit(db, scope, actor, fact, { kind: 'correct', value }, event, now) === 'applied'
  );
}

export function editQuestionnaireAnswer(
  db: Database,
  scope: ConnectionScope,
  actor: UserId,
  attempt: string,
  template: QuestionnaireRevision,
  position: number,
  value: string,
  event: ProfileCommandEvent,
  now: number,
  visibility: 'preserve' | 'publish' = 'preserve',
) {
  requireInput(
    db.inTransaction &&
      chatKind(scope) === 'group' &&
      event.scope.chatId === scope.chatId &&
      event.scope.generation === scope.generation,
  );
  const field =
    questionnaireFieldPrefix + JSON.stringify([template.ref.key, template.ref.revision, position]);
  const fact = selectOwnProfile(db, scope, actor, now).find((row) => row.fieldKey === field);
  if (fact)
    return (
      writeProfileEdit(
        db,
        scope,
        actor,
        fact,
        { kind: 'correct', value },
        event,
        now,
        visibility === 'publish' || fact.visibility === 'chat' ? attempt : undefined,
      ) === 'applied'
    );
  recordQuestionnaireFacts(
    db,
    scope,
    attempt,
    template,
    { userId: actor, messageId: event.messageId, at: event.at, text: value },
    { [position]: value },
    now,
  );
  return true;
}

export function createProfileFactStore(lifecycle: LifecycleBackend) {
  function record(
    scope: ConnectionScope,
    actorId: UserId,
    sourceKind: FactSourceKind,
    input: ProfileFactInput,
    automatic = false,
  ): ProfileFactWriteResult {
    object(input, ['subjectId', 'messageId', 'change']);
    const { subjectId, messageId, change } = input;
    compositeId(subjectId);
    compositeId(actorId);
    const platform = scope.chatId.split(':')[0];
    requireInput(subjectId.split(':')[0] === platform && actorId.split(':')[0] === platform);
    requireInput(Number.isSafeInteger(messageId) && messageId > 0);
    const slot = validate(change);
    if (slot.fieldKey.startsWith(questionnaireFieldPrefix)) return 'blocked';
    if (sourceKind === 'admin' ? actorId === subjectId : actorId !== subjectId) return 'blocked';
    if (sourceKind !== 'self' && change.kind !== 'set') return 'blocked';
    return lifecycle.transaction(scope, (db) => {
      const now = Date.now();
      const source = origin(db, scope, messageId, sourceKind === 'inferred', now);
      if (
        !source ||
        source.userId !== actorId ||
        !profileAdmitted(db, scope, subjectId, source.at, 'write') ||
        (actorId !== subjectId && !profileAdmitted(db, scope, actorId, source.at, 'write')) ||
        !db.prepare('SELECT 1 FROM chats WHERE chat_id=? AND enabled=1').get(scope.chatId)
      )
        return 'blocked';

      if (
        sourceKind === 'inferred' &&
        !inferenceAllowed(db, scope, subjectId, source, slot, automatic)
      )
        return 'blocked';

      const participant = db
        .prepare('SELECT status FROM chat_participants WHERE chat_id=? AND user_id=?')
        .get(scope.chatId, subjectId) as { status: string } | undefined;
      if (
        (sourceKind === 'admin' && participant?.status !== 'present') ||
        (participant && !['present', 'unknown'].includes(participant.status))
      )
        return 'blocked';

      ensureProfile(db, scope.chatId, subjectId, source.at, now);

      const write = db
        .prepare(
          `INSERT INTO profile_facts(
        chat_id,user_id,field_key,value,source_kind,source_user_id,source_message_id,source_note,
        reliability,visibility,created_at,updated_at,generation,source_at,event_key,interest_key,change_kind
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
        )
        .run(
          scope.chatId,
          subjectId,
          slot.fieldKey,
          slot.value,
          sourceKind,
          source.userId,
          source.messageId,
          change.kind === 'set' ? (change.sourceNote ?? null) : null,
          change.kind === 'set' ? change.reliability : 'unknown',
          change.kind === 'visibility' ? change.visibility : 'chat',
          now,
          now,
          scope.generation,
          source.at,
          eventKey(source.messageId),
          slot.interest,
          change.kind,
        );
      if (!write.changes) return 'duplicate';
      db.prepare(
        `UPDATE participant_profiles SET updated_at=max(updated_at,?)
        WHERE chat_id=? AND user_id=?`,
      ).run(now, scope.chatId, subjectId);
      return 'recorded';
    });
  }
  function recordSubmittedField(
    db: Database,
    scope: ConnectionScope,
    user: UserId,
    source: number,
    item: SubmittedField,
  ) {
    requireInput(db.inTransaction);
    const result = record(scope, user, 'self', {
      subjectId: user,
      messageId: source,
      change: { kind: 'set', fieldKey: item.field, value: item.value, reliability: 'unverified' },
    });
    if (result !== 'recorded') return result;
    const linked = db
      .prepare(
        `INSERT INTO submitted_questionnaire_fields
       SELECT f.id FROM profile_facts f JOIN messages m ON m.id=? AND m.chat_id=f.chat_id
         AND m.platform_message_id=f.source_message_id AND m.user_id=f.user_id
       WHERE f.chat_id=? AND f.generation=? AND f.user_id=? AND f.field_key=? AND f.value=?
         AND f.source_kind='self' AND f.change_kind='set'`,
      )
      .run(source, scope.chatId, scope.generation, user, item.field, item.value);
    if (linked.changes !== 1) throw new Error('profile_write_unconfirmed');
    return result;
  }
  return { record, writePrivateFact, recordSubmittedField };
}

export function submittedProfileTarget(
  life: LifecycleBackend,
  scope: ConnectionScope,
  replyId: string,
  author: UserId,
) {
  return life.transaction(scope, (db) =>
    Boolean(
      db
        .prepare(
          `SELECT 1 FROM context_visible_messages
    WHERE chat_id=? AND platform_message_id=? AND user_id=?
      AND role='user' AND sender_bot=0 AND purpose='conversation' AND forwarded_sources IS NULL
      AND NOT EXISTS (SELECT 1 FROM message_voice_recordings WHERE message_id=context_visible_messages.id)`,
        )
        .get(scope.chatId, replyId, author),
    ),
  );
}

export function submittedProfile(
  life: LifecycleBackend,
  scope: ConnectionScope,
  requestId: number,
  direct?: QuestionnaireRevision,
) {
  const records = createProfileFactStore(life);
  function directTarget(
    db: Database,
    request: Origin,
    template: QuestionnaireRevision,
    now: number,
  ) {
    const bounds = historyBounds(db, scope.chatId, now);
    const message = db
      .prepare(
        `SELECT q.reply_to_message_id AS parent,p.text AS questions FROM messages q
       JOIN chats c ON c.chat_id=q.chat_id AND c.enabled=1 AND c.response_mode<>'silent'
       LEFT JOIN context_visible_messages p ON p.chat_id=q.chat_id AND p.platform_message_id=q.reply_to_message_id
         AND p.id<q.id AND p.role='assistant' AND p.purpose='conversation' AND p.id>? AND p.timestamp>?
       WHERE q.id=? AND q.chat_id=? AND q.attachment_count=0 AND q.forwarded_sources IS NULL
         AND NOT EXISTS(SELECT 1 FROM message_voice_recordings WHERE message_id=q.id)
         AND NOT EXISTS(SELECT 1 FROM questionnaire_progress WHERE chat_id=q.chat_id AND generation=? AND user_id=q.user_id AND state<>'completed')
         AND NOT EXISTS(SELECT 1 FROM questionnaire_show_receipts WHERE chat_id=q.chat_id AND generation=? AND receipt=q.reply_to_message_id)
         AND NOT EXISTS(SELECT 1 FROM questionnaire_invitation_parts p JOIN greeting_windows w ON w.id=p.window_id
           WHERE w.chat_id=q.chat_id AND w.generation=? AND p.receipt=q.reply_to_message_id)`,
      )
      .get(
        bounds.clearedThrough,
        bounds.expiredThrough,
        requestId,
        scope.chatId,
        scope.generation,
        scope.generation,
        scope.generation,
      ) as { parent: string | null; questions: string | null } | undefined;
    if (!message) return;
    if (
      message.parent
        ? !message.questions || !matchesQuestionList(message.questions, template.questions)
        : !ownSubmission(request.text)
    )
      return;
    return { sourceId: requestId, attachmentCount: 0 };
  }
  function source(db: Database) {
    const now = Date.now();
    const request = origin(db, scope, requestId, true, now);
    if (
      !request ||
      chatKind(scope) !== 'group' ||
      (!direct &&
        !isSaveSubmittedQuestionnaire(request.text) &&
        !db
          .prepare(
            "SELECT 1 FROM command_requests WHERE source=? AND generation=? AND action='formSave' AND receipt IS NULL AND consumed IS NULL",
          )
          .get(requestId, scope.generation))
    )
      return;
    // Цель берём только из пары сообщений в журнале. Модель не задаёт ни автора, ни номер.
    const target = direct
      ? directTarget(db, request, direct, now)
      : (db
          .prepare(
            `SELECT s.id AS sourceId, s.attachment_count AS attachmentCount
       FROM messages q
       JOIN messages s ON s.chat_id=q.chat_id AND s.platform_message_id=q.reply_to_message_id AND s.id<q.id
       JOIN chats c ON c.chat_id=q.chat_id AND c.enabled=1 AND c.response_mode<>'silent'
       WHERE q.id=? AND q.chat_id=? AND q.attachment_count=0
       AND q.forwarded_sources IS NULL AND s.forwarded_sources IS NULL
       AND NOT EXISTS (SELECT 1 FROM message_voice_recordings WHERE message_id IN (q.id,s.id))`,
          )
          .get(requestId, scope.chatId) as
          { sourceId: number; attachmentCount: number | null } | undefined);
    if (!target) return;
    const form = origin(db, scope, target.sourceId, true, now);
    if (!form || !profileAdmitted(db, scope, form.userId, form.at, 'write')) return;
    const existing = db
      .prepare(
        `SELECT count(*) FROM profile_facts f JOIN submitted_questionnaire_fields b ON b.fact_id=f.id
        WHERE chat_id=? AND generation=? AND user_id=?
        AND source_message_id=? AND source_kind='self' AND change_kind='set'`,
      )
      .pluck()
      .get(scope.chatId, scope.generation, form.userId, form.messageId) as number;
    return { ...form, ...target, existing, actor: request.userId, command: request.messageId };
  }
  type Submission = NonNullable<ReturnType<typeof source>>;
  function matched(db: Database, expected: Submission) {
    const form = source(db);
    if (
      form &&
      form.actor === expected.actor &&
      form.command === expected.command &&
      form.messageId === expected.messageId &&
      form.at === expected.at &&
      form.attachmentCount === expected.attachmentCount &&
      form.sourceId === expected.sourceId &&
      form.userId === expected.userId &&
      form.text === expected.text
    )
      return form;
  }
  return {
    read: () => life.transaction(scope, source),
    current: (expected: Submission, count: number) =>
      life.transaction(scope, (db) => matched(db, expected)?.existing === count),
    receipt(expected: Submission) {
      return life.transaction(scope, (db) => {
        const row = readQuestionnaireChange(db, scope, expected.sourceId, 'save');
        if (row?.request === requestId && matched(db, expected)?.existing === row.recorded)
          return row;
      });
    },
    save(
      expected: Submission,
      fields: readonly SubmittedField[],
      partial = false,
      orderedRevision?: number,
    ) {
      return life.transaction(scope, (db) => {
        const form = matched(db, expected);
        if (!form) return;
        if (form.existing || readQuestionnaireChange(db, scope, form.sourceId, 'save'))
          return { recorded: 0, duplicate: form.existing };
        const { sourceId } = form;
        let recorded = 0;
        let duplicate = 0;
        for (const item of fields) {
          const result = records.recordSubmittedField(db, scope, form.userId, sourceId, item);
          if (result === 'blocked') throw new Error('profile_source_unavailable');
          if (item.private) {
            const visibility = records.record(scope, form.userId, 'self', {
              subjectId: form.userId,
              messageId: sourceId,
              change: {
                kind: 'visibility',
                fieldKey: item.field,
                visibility: 'bot',
                ...(item.field === 'interest' && { interest: item.value }),
              },
            });
            if (visibility !== 'recorded') throw new Error('profile_visibility_unavailable');
          }
          if (result === 'recorded') recorded++;
          if (result === 'duplicate') duplicate++;
        }
        // Учитываем только собственные изменения этой анкеты. Фоновые факты не подтверждают команду.
        if (source(db)?.existing !== recorded) throw new Error('profile_write_unconfirmed');
        if (recorded)
          recordQuestionnaireChange(db, scope, {
            request: requestId,
            source: sourceId,
            action: 'save',
            recorded,
            partial: partial || duplicate > 0,
            ...(orderedRevision && { orderedRevision }),
          });
        return { recorded, duplicate };
      });
    },
  };
}

/** Вход извлечения F5.7 с повторной проверкой исходной реплики в SQLite. */
const inference = new WeakMap<
  Storage,
  (scope: ConnectionScope, input: ProfileFactInput, mode?: 'automatic') => ProfileFactWriteResult
>();
export function registerProfileInference(
  storage: Storage,
  facts: ReturnType<typeof createProfileFactStore>,
) {
  inference.set(storage, (scope, input, mode) =>
    facts.record(scope, input.subjectId, 'inferred', input, mode === 'automatic'),
  );
}
export function profileInference(storage: Storage) {
  const record = inference.get(storage);
  requireInput(record !== undefined);
  return record;
}
