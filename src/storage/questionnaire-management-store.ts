import { createHash } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope, PublishedPart, UserId } from '../contracts/index';
import type { QuestionnaireRevision } from '../contracts/questionnaire';
import { claimControlMessage, readChatControl } from './chat-control-store';
import { lifecycleBackend } from './lifecycle-store';
import { chatKind } from './connection-scope';
import { appendMessage } from './messages';
import { profileAdmitted } from './personal-data-store';
import {
  createProfileFactStore,
  editQuestionnaireAnswer,
  editSubmittedAnswer,
} from './profile-fact-store';
import { selectOwnProfile } from './profile-fact-selection';
import { inferenceField, isKnownInferenceField } from './profile-inference-evidence';
import { questionnaireStore } from './questionnaire-store';
import {
  correctionPosition,
  correctionValue,
  questionnaireCorrection,
} from '../core/questionnaire/correction';
import { readQuestionnaireChange, recordQuestionnaireChange } from './questionnaire-operations';
import { questionnaireSource, isQuestionnaireMember } from './questionnaire-input';
import { questionnaireMessageSequence } from './questionnaire-types';
import { submittedQuestionnaireIds } from './questionnaire-fields';
import type { Storage } from './types';
import { requireInput } from './validation';

const subject = 'chat_id=? AND generation=? AND user_id=?';
const promptKey = 'chat_id=? AND generation=? AND receipt=?';

function permitted(db: Database, scope: ConnectionScope, actor: UserId, at: number) {
  const control = readChatControl(db, scope.chatId);
  return (
    chatKind(scope) === 'group' &&
    control.enabled &&
    control.mode !== 'silent' &&
    isQuestionnaireMember(db, scope, actor) &&
    profileAdmitted(db, scope, actor, at, 'write')
  );
}
function completed(db: Database, scope: ConnectionScope, actor: UserId) {
  const row = db
    .prepare(
      `SELECT attempt,template FROM questionnaire_progress WHERE ${subject} AND state='completed'`,
    )
    .get(scope.chatId, scope.generation, actor) as
    { attempt: string; template: string } | undefined;
  if (!row) return null;
  const args = [scope.chatId, scope.generation, actor] as const;
  const answers = db
    .prepare(
      `SELECT id FROM profile_facts WHERE ${subject} AND field_key IN
    (SELECT field_key FROM questionnaire_answer_facts WHERE ${subject} AND attempt=?) ORDER BY id`,
    )
    .pluck()
    .all(...args, ...args, row.attempt);
  const submitted = submittedQuestionnaireIds(db, scope, actor);
  const picture = db
    .prepare(
      `SELECT revision,attempt FROM questionnaire_pictures
    WHERE ${subject} AND image IS NOT NULL`,
    )
    .get(...args) as { revision: string; attempt: string | null } | undefined;
  const revision = createHash('sha256')
    .update(JSON.stringify([row.attempt, answers, submitted, picture]))
    .digest('hex');
  return {
    attempt: row.attempt,
    template: JSON.parse(row.template) as QuestionnaireRevision,
    revision,
    submitted: submitted.length > 0,
    removesPicture: picture?.attempt === row.attempt,
  };
}
export function eraseQuestionnaireAttempt(
  db: Database,
  chat: string,
  generation: number,
  user: string,
  attempt: string,
) {
  requireInput(db.inTransaction);
  const args = [chat, generation, user, attempt] as const;
  const key = subject + ' AND attempt=?';
  db.prepare(
    `DELETE FROM profile_facts WHERE ${subject} AND field_key IN
    (SELECT field_key FROM questionnaire_answer_facts WHERE ${key})`,
  ).run(chat, generation, user, ...args);
  db.prepare('DELETE FROM questionnaire_inputs WHERE chat_id=? AND generation=? AND attempt=?').run(
    chat,
    generation,
    attempt,
  );
  // Старые ответы на сообщения бота остаются служебными и после нового заполнения.
  db.prepare(
    `INSERT OR IGNORE INTO questionnaire_management_prompts
    (chat_id,generation,receipt,first_position,last_position,expires_at)
    SELECT chat_id,generation,legacy_access_prompt_id,0,0,0 FROM questionnaire_progress
    WHERE ${key} AND legacy_access_prompt_id IS NOT NULL
    UNION ALL SELECT chat_id,generation,prompt_message_id,0,0,0 FROM questionnaire_presentations
    WHERE ${key} AND prompt_message_id IS NOT NULL`,
  ).run(...args, ...args);
  db.prepare('DELETE FROM questionnaire_progress WHERE ' + key).run(...args);
}
function correctionState(db: Database, scope: ConnectionScope, user: UserId, now: number) {
  if (!permitted(db, scope, user, now)) return;
  const manual = completed(db, scope, user);
  const ids = new Set(submittedQuestionnaireIds(db, scope, user));
  const profile = selectOwnProfile(db, scope, user, now);
  const submitted = profile.filter((f) => ids.has(f.factId));
  if (!manual && !submitted.length) return;
  // Номер в готовой анкете относится только к исходному списку, а не к новой редакции.
  const orderedRevision = manual
    ? undefined
    : (db
        .prepare(
          `SELECT o.ordered_revision FROM questionnaire_operations o
     JOIN messages m ON m.id=o.source AND m.chat_id=? AND m.user_id=?
     WHERE o.generation=? AND o.action='save'
     ORDER BY o.request DESC LIMIT 1`,
        )
        .pluck()
        .get(scope.chatId, user, scope.generation) as number | null | undefined);
  const version = createHash('sha256')
    .update(
      JSON.stringify([
        manual?.revision,
        orderedRevision,
        submitted.map((f) => [f.factId, f.restrictionId]),
      ]),
    )
    .digest('hex');
  return { manual, submitted, profile, version, orderedRevision };
}

export function questionnaireManagementStore(storage: Storage) {
  const lifecycle = lifecycleBackend(storage);
  return {
    version(scope: ConnectionScope, user: UserId) {
      return lifecycle.transaction(
        scope,
        (db) => correctionState(db, scope, user, Date.now())?.version,
      );
    },
    corrected(scope: ConnectionScope, user: UserId, id: number) {
      return lifecycle.transaction(
        scope,
        (db) =>
          permitted(db, scope, user, Date.now()) &&
          readQuestionnaireChange(db, scope, id, 'edit')?.request === id,
      );
    },
    correct(scope: ConnectionScope, user: UserId, id: number, version: string, initial = id) {
      return lifecycle.transaction(scope, (db) => {
        const now = Date.now();
        const state = correctionState(db, scope, user, now);
        const source = questionnaireSource(db, scope, user, id, now);
        const request =
          initial === id ? source : questionnaireSource(db, scope, user, initial, now);
        if (
          !request ||
          !source ||
          state?.version !== version ||
          readQuestionnaireChange(db, scope, id, 'edit')
        )
          return 'changed';
        const inReply = Boolean(
          db
            .prepare(
              `SELECT 1 FROM messages q JOIN context_visible_messages p
          ON p.chat_id=q.chat_id AND p.platform_message_id=q.reply_to_message_id AND p.role='assistant'
          WHERE q.id=? AND p.id<q.id`,
            )
            .get(initial),
        );
        const change = questionnaireCorrection(request.text, inReply);
        if (!change) return 'unclear';
        const { manual, submitted } = state;
        const index = correctionPosition(change.field);
        const ordered =
          index && state.orderedRevision ? questionnaireStore(storage).current(scope) : null;
        if (ordered && ordered.ref.revision !== state.orderedRevision) return 'changed';
        const slot = ordered?.questions.find((q) => q.position === index);
        const key = inferenceField(slot?.text ?? change.field);
        if (
          key.startsWith('questionnaire:') ||
          (slot && ordered?.questions.filter((q) => inferenceField(q.text) === key).length !== 1)
        )
          return 'unclear';
        const numeric =
          initial === id || !change.value ? undefined : correctionPosition(source.text.trim());
        const questions =
          manual?.template.questions.filter((q) =>
            index ? q.position === index : inferenceField(q.text.replace(/[?.!]$/u, '')) === key,
          ) ?? [];
        const facts = submitted.filter(
          (f) => f.fieldKey === key || inferenceField(f.fieldKey.replace(/[?.!]$/u, '')) === key,
        );
        if (!index && questions.length > 1 && !numeric) return 'position';
        const position = numeric ?? index ?? questions[0]?.position;
        const question = questions.find((q) => q.position === position);
        let fact = facts[0];
        if (facts.length > 1) {
          if (!change.value || key !== 'interest') return 'unclear';
          if (initial === id) return 'interest';
          const chosen = correctionValue(source.text);
          const matches = facts.filter((item) => item.value === chosen);
          if (matches.length !== 1) return 'unclear';
          fact = matches[0];
        } else if (numeric && change.value && !question) return 'unclear';
        const add =
          !manual &&
          !fact &&
          change.supplement &&
          (slot || isKnownInferenceField(key)) &&
          !state.profile.some((item) => item.fieldKey === key);
        if (!question && !fact && !add) return 'unclear';
        const value = change.value ?? (initial !== id ? correctionValue(source.text) : undefined);
        if (!value) return 'value';
        const event = { scope, messageId: source.platformMessageId, at: source.timestamp };
        const applied = add
          ? createProfileFactStore(lifecycle).recordSubmittedField(db, scope, user, id, {
              field: key,
              value,
            }) === 'recorded'
          : fact && (!numeric || key === 'interest')
            ? editSubmittedAnswer(db, scope, user, fact, value, event, now)
            : manual &&
              question &&
              editQuestionnaireAnswer(
                db,
                scope,
                user,
                manual.attempt,
                manual.template,
                question.position,
                value,
                event,
                now,
              );
        if (!applied) return 'unclear';
        recordQuestionnaireChange(db, scope, {
          request: id,
          source: id,
          action: 'edit',
          recorded: 1,
          partial: false,
        });
        return 'saved';
      });
    },
    open(scope: ConnectionScope, actor: UserId, sequence: number, at: number, now: number) {
      return lifecycle.transaction(scope, (db) => {
        if (
          !permitted(db, scope, actor, at) ||
          !permitted(db, scope, actor, now) ||
          !claimControlMessage(db, scope.chatId, actor, {
            sourceChatId: scope.chatId,
            messageId: sequence,
            timestamp: at,
          })
        )
          return undefined;
        return (
          completed(db, scope, actor) ??
          (submittedQuestionnaireIds(db, scope, actor).length ? ('submitted' as const) : null)
        );
      });
    },
    current(
      scope: ConnectionScope,
      actor: UserId,
      attempt: string,
      now: number,
      revision?: string,
    ) {
      return lifecycle.transaction(scope, (db) => {
        if (!permitted(db, scope, actor, now)) return false;
        const form = completed(db, scope, actor);
        return form?.attempt === attempt && (revision === undefined || form.revision === revision);
      });
    },
    remember(
      scope: ConnectionScope,
      actor: UserId,
      attempt: string,
      part: PublishedPart,
      first: number,
      last: number,
      now: number,
      action: 'edit' | 'delete' = 'edit',
      revision?: string,
    ) {
      const receipt = questionnaireMessageSequence(part.messageId);
      requireInput(receipt !== null);
      return lifecycle.transaction(scope, (db) => {
        if (!permitted(db, scope, actor, now)) return false;
        const form = completed(db, scope, actor);
        if (form?.attempt !== attempt || (action === 'delete' && revision !== form.revision))
          return false;
        const inserted = db
          .prepare(
            `INSERT INTO questionnaire_management_prompts
          (chat_id,generation,receipt,user_id,attempt,first_position,last_position,expires_at,action,target_revision)
          VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
          )
          .run(
            scope.chatId,
            scope.generation,
            receipt,
            actor,
            attempt,
            first,
            last,
            now + (action === 'edit' ? 86400000 : 900000),
            action,
            revision ?? null,
          );
        if (!inserted.changes) return false;
        const saved = appendMessage(db, {
          ...part,
          chatId: scope.chatId,
          role: 'assistant',
          senderBot: true,
        });
        requireInput(saved.status === 'inserted');
        db.prepare("UPDATE messages SET purpose='service_notice' WHERE id=?").run(saved.id);
        return true;
      });
    },
    hasPrompt(scope: ConnectionScope, id: string) {
      const receipt = questionnaireMessageSequence(id);
      return (
        receipt !== null &&
        lifecycle.transaction(
          scope,
          (db) =>
            !!db
              .prepare('SELECT 1 FROM questionnaire_management_prompts WHERE ' + promptKey)
              .get(scope.chatId, scope.generation, receipt),
        )
      );
    },
    reply(
      scope: ConnectionScope,
      actor: UserId,
      receipt: number,
      sequence: number,
      text: string,
      at: number,
      now: number,
    ) {
      return lifecycle.transaction(scope, (db) => {
        const row = db
          .prepare('SELECT * FROM questionnaire_management_prompts WHERE ' + promptKey)
          .get(scope.chatId, scope.generation, receipt) as
          | {
              user_id: string | null;
              attempt: string | null;
              first_position: number;
              last_position: number;
              expires_at: number;
              action: 'edit' | 'delete';
              target_revision: string | null;
            }
          | undefined;
        if (
          !row ||
          row.user_id !== actor ||
          sequence <= receipt ||
          !permitted(db, scope, actor, at) ||
          !permitted(db, scope, actor, now) ||
          !claimControlMessage(db, scope.chatId, actor, {
            sourceChatId: scope.chatId,
            messageId: sequence,
            timestamp: at,
          })
        )
          return null;
        const form = completed(db, scope, actor);
        if (!form || form.attempt !== row.attempt || now >= row.expires_at || at >= row.expires_at)
          return row.action === 'edit'
            ? 'Срок списка истёк. Отправьте /анкета изменить ещё раз.'
            : 'Срок подтверждения истёк. Анкета сохранена.';
        if (row.action === 'delete') {
          const choice = text.trim().toLowerCase();
          if (choice === 'оставить') {
            db.prepare(
              'UPDATE questionnaire_management_prompts SET user_id=NULL,attempt=NULL,expires_at=0 WHERE ' +
                promptKey,
            ).run(scope.chatId, scope.generation, receipt);
            return 'Анкета сохранена.';
          }
          if (choice !== 'удалить') return 'Ответьте на запрос словом «Удалить» или «Оставить».';
          if (row.target_revision !== form.revision)
            return 'Анкета изменилась. Для удаления отправьте /анкета удалить ещё раз.';
          db.prepare('INSERT INTO questionnaire_removals VALUES(?,?,?,?,?,?)').run(
            scope.chatId,
            scope.generation,
            actor,
            form.attempt,
            now,
            sequence,
          );
          eraseQuestionnaireAttempt(db, scope.chatId, scope.generation, actor, form.attempt);
          return form.submitted
            ? 'Ручная анкета удалена. Ответы, сохранённые отдельно, остались в профиле. Посмотреть — /анкета.'
            : 'Анкета удалена. Заполнить её заново — /анкета.';
        }
        const match = /^([1-9]\d*)\s+([\s\S]+)$/u.exec(text.trim());
        const position = Number(match?.[1]);
        const value = match?.[2]?.trim();
        if (
          !value ||
          position < row.first_position ||
          position > row.last_position ||
          !form.template.questions.some((q) => q.position === position)
        )
          return 'Ответьте на сообщение с нужным вопросом его номером и новым ответом, например «2 Казань».';
        return editQuestionnaireAnswer(
          db,
          scope,
          actor,
          form.attempt,
          form.template,
          position,
          value,
          { scope, messageId: String(sequence), at },
          now,
          // Нумерованный редактор публикует новый ответ. Обычная правка сохраняет ограничения.
          'publish',
        )
          ? `Ответ на вопрос № ${position} сохранён.`
          : null;
      });
    },
  };
}
