import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import type { ConnectionScope, UserId } from '../src/contracts/index';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { personalDataStore } from '../src/storage/personal-data-store';
import { reconcileStagedPersonalData } from '../src/storage/personal-data-restore';
import { departureGraceMs } from '../src/storage/participant-departures';
import { participantRegistryStore } from '../src/storage/participant-registry';
import { profileCommandStore } from '../src/storage/profile-command-store';
import { selectOwnProfile } from '../src/storage/profile-fact-selection';
import { questionnaireManagementStore } from '../src/storage/questionnaire-management-store';
import {
  seedLegacyPrivateForm,
  seedLegacyQuestionnaireRestriction,
} from './helpers/questionnaire-upgrade';
import { editQuestionnaireAnswer } from '../src/storage/profile-fact-store';
import { questionnaireViewStore } from '../src/storage/questionnaire-view-store';
import { questionnairePictureStore } from '../src/storage/questionnaire-picture';
import { questionnaireProgressStore } from '../src/storage/questionnaire-progress-store';
import { questionnaireStore } from '../src/storage/questionnaire-store';
import { questionnaireQuestions } from '../src/core/questionnaires/legacy-template';
import { removeRecapRequestSchema } from './helpers/storage-fixture';
import { openStorage, scopeFor } from './helpers/connection-scope';
import { alice, group, neighbor, profileFixture, twin } from './helpers/profile-fact-fixture';

type Fixture = Awaited<ReturnType<typeof profileFixture>>;
const question = 'Чем увлекаетесь?';
const answers = { '1': 'Шахматы', '3': 'Го' };

function removeRecentSchema(db: Database.Database) {
  removeRecapRequestSchema(db);
  db.exec(`DROP TRIGGER topic_source_deleted;
    DROP TRIGGER topic_source_changed;
    DROP TRIGGER topic_source_hidden;
    DROP TRIGGER topic_source_departed;
    DROP TABLE topic_inputs;
    DROP TABLE topic_fact_sources;
    DROP TABLE topic_facts;
    DROP TABLE topic_messages;
    DROP TABLE conversation_topics;
    DROP VIEW recap_visible_messages;
    DROP VIEW personal_visible_messages;
    CREATE VIEW personal_visible_messages AS SELECT m.* FROM messages m
      WHERE m.id NOT IN (SELECT message_id FROM personal_hidden_messages)
      AND m.id NOT IN (SELECT answer_id FROM departed_profile_answers)
      AND NOT EXISTS (SELECT 1 FROM connection_source_boundaries b WHERE b.chat_id=m.chat_id AND m.id<=b.message_floor);
    ALTER TABLE connection_observations DROP COLUMN resumed_revision;
    DROP VIEW recap_recovery_candidates;
    DROP TABLE recap_source_exclusions;
    DROP TABLE connection_poll_gaps;
    DROP TABLE poll_command_receipts;
    DROP TABLE poll_checkpoints;
    DROP TRIGGER recap_source_journal_edit;
    DROP TRIGGER recap_source_hide;
    DROP TRIGGER recap_source_departed;
    DROP TABLE recap_recovery_sources;
    DROP TABLE recap_recovery_days;`);
}

function revision(scope: ConnectionScope) {
  return {
    ref: { chatId: scope.chatId, generation: scope.generation, key: 'example', revision: 2 },
    questions: questionnaireQuestions([question, 'Что пропустить?', question]),
  };
}

async function pending(f: Fixture, scope: ConnectionScope, user: UserId, messageId: string) {
  const store = questionnaireProgressStore(f.storage);
  const actor = store.participant(scope, user);
  const { attempt, presentation } = actor.open(100, () => revision(scope))!;
  actor.takePresentation(100);
  actor.shown(presentation, 100);
  const id = await f.message(scope, user, messageId, 120, false, 'Шахматы и Го');
  expect(actor.accept(attempt, id, 120)).toBe(true);
  return { store, actor, id };
}

function own(f: Fixture, scope: ConnectionScope, user: UserId = alice) {
  return lifecycleBackend(f.storage).transaction(scope, (db) =>
    selectOwnProfile(db, scope, user, Date.now()),
  );
}

test('одинаковые ID не меняют видимость ответов, фото и место доставки', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat(group, [group, alice, neighbor]);
    const other = await f.chat(neighbor, [neighbor, group]);
    const direct = await f.chat(alice, [alice]);
    const unknown = await f.chat('vk:unknown', [alice]);
    const { store, id } = await pending(f, scope, group, '200');
    expect(store.finish(scope, id, 130, answers, () => true)).toBe(true);
    for (const target of [direct, unknown])
      expect(store.participant(target, alice).open(132, () => revision(target))).toBeNull();
    lifecycleBackend(f.storage).transaction(scope, (db) =>
      seedLegacyQuestionnaireRestriction(db, scope, group, 3, 135),
    );
    const target = { scope, user: group } as const;
    const images = questionnairePictureStore(f.storage);
    const code = images.offer(target, { reference: '43:1' }, '201', 140, 140)!;
    const photo = Buffer.from('Пример');
    expect(images.commit(target, code, photo, 141)).toBe('saved');
    await f.reopen();
    const current = scopeFor(f.storage, scope.chatId);
    const personal = scopeFor(f.storage, direct.chatId);
    const adjacent = scopeFor(f.storage, other.chatId);
    const views = questionnaireViewStore(f.storage);
    const card = views.read(current, personal, alice, group, 150)!;
    expect(card.pairs).toEqual([{ question, answer: 'Шахматы' }]);
    expect(views.load(current, personal, alice, group, card.signature, 150)?.base64).toBe(
      photo.toString('base64'),
    );
    expect(views.read(current, adjacent, neighbor, group, 150)).toBeNull();
    expect(views.load(current, adjacent, neighbor, group, card.signature, 150)).toBeUndefined();
    expect(views.read(current, personal, group, alice, 150)).toBeNull();
    expect(views.read(adjacent, adjacent, neighbor, group, 150)?.filled).toBe(false);
    expect(views.read(personal, personal, alice, alice, 150)).toBeNull();
  } finally {
    await f.close();
  }
});

test('прежнее личное задание сохраняет служебное происхождение и не записывает ответ', async () => {
  const f = await profileFixture();
  try {
    const direct = await f.chat(alice, [alice]);
    const message = await f.message(direct, alice, '200', 120, false, 'Я Аня');
    lifecycleBackend(f.storage).transaction(direct, (db) =>
      seedLegacyPrivateForm(db, direct, 100, undefined, message),
    );
    await f.reopen();
    const scope = scopeFor(f.storage, alice);
    const store = questionnaireProgressStore(f.storage);
    expect(store.owns(scope, message)).toBe(true);
    expect(store.pending(scope, message, 125)).toBeNull();
    expect(store.finish(scope, message, 130, { 1: 'Аня' }, () => true)).toBe(false);
    expect(own(f, scope)).toEqual([]);
  } finally {
    await f.close();
  }
});

test('позиции одинаковых вопросов, источник и изоляция беседы и лички сохраняются после перезапуска', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat();
    const direct = await f.chat(alice, [alice]);
    const { store, id } = await pending(f, scope, alice, '200');
    const templates = questionnaireStore(f.storage);
    templates.recordPrompt(scope, twin, 1, {
      messageId: '201',
      userId: 'vk:-314',
      authorName: 'Пенёк',
      timestamp: 125,
      text: 'Редактор',
    });
    expect(
      templates.replace(
        scope,
        twin,
        { receipt: '201', eventId: 202, eventAt: 126, text: 'Новый вопрос?\nВторой вопрос?' },
        126,
      ),
    ).toMatchObject({ status: 'applied' });
    expect(store.finish(scope, id, 130, answers, () => true)).toBe(true);
    expect(store.finish(scope, id, 131, answers, () => true)).toBe(false);
    lifecycleBackend(f.storage).transaction(direct, (db) =>
      seedLegacyPrivateForm(db, direct, 130, { '3': 'Го' }),
    );
    const privateAnswer = personalDataStore(f.storage).export(direct, alice, 130);
    expect(privateAnswer.questionnaire?.questions[2]?.answer).toBe('Го');
    await f.reopen();

    const restored = scopeFor(f.storage, group);
    const facts = own(f, restored);
    expect(facts).toMatchObject([
      {
        question,
        value: 'Шахматы',
        sourceKind: 'self',
        visibility: 'chat',
      },
      { question, value: 'Го', sourceKind: 'self', visibility: 'chat' },
    ]);
    expect(facts[0]?.fieldKey).not.toBe(facts[1]?.fieldKey);
    expect(own(f, scopeFor(f.storage, alice))).toMatchObject([
      { question: 'Чем увлекаешься?', value: 'Го', sourceKind: 'self', visibility: 'bot' },
    ]);
    expect(f.storage.profileFacts.read(restored, alice).facts).toHaveLength(2);
    expect(f.storage.profileFacts.cardFacts(restored, alice)).toHaveLength(2);
    const origins = lifecycleBackend(f.storage).transaction(restored, (db) =>
      db
        .prepare(
          `SELECT f.source_user_id,f.source_message_id,q.template_revision,q.position FROM
        questionnaire_answer_facts q JOIN profile_facts f ON f.id=q.fact_id WHERE f.chat_id=? ORDER BY q.position`,
        )
        .all(group),
    );
    expect(origins).toEqual([
      { source_user_id: alice, source_message_id: '200', template_revision: 2, position: 1 },
      { source_user_id: alice, source_message_id: '200', template_revision: 2, position: 3 },
    ]);
  } finally {
    await f.close();
  }
});

test('ошибка записи позиции откатывает всё завершение; пропуск всех вопросов создаёт только состояние анкеты', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat();
    const { store, actor, id } = await pending(f, scope, alice, '200');
    const life = lifecycleBackend(f.storage);
    life.transaction(scope, (db) =>
      db.exec(`CREATE TRIGGER fail_answer BEFORE INSERT ON questionnaire_answer_facts
      WHEN NEW.position=3 BEGIN SELECT raise(ABORT,'test'); END`),
    );
    expect(() => store.finish(scope, id, 130, answers, () => true)).toThrow();
    expect(actor.current(131)?.state).toBe('processing');
    expect(own(f, scope)).toEqual([]);
    expect(
      life.transaction(scope, (db) =>
        db.prepare("SELECT attempt FROM questionnaire_progress WHERE state='completed'").all(),
      ),
    ).toEqual([]);
    life.transaction(scope, (db) => db.exec('DROP TRIGGER fail_answer'));
    expect(store.finish(scope, id, 132, {}, () => true)).toBe(false);
    expect(actor.current(132)?.state).toBe('processing');
    expect(store.finish(scope, id, 133, answers, () => true)).toBe(true);
    expect(actor.current(134)?.state).toBe('completed');
    expect(own(f, scope)).toHaveLength(2);
  } finally {
    await f.close();
  }
});

test('обновление переносит только проверяемые цитаты действующего профиля и открывает публичные поля завершённых анкет', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat();
    const first = await pending(f, scope, alice, '200');
    const second = await pending(f, scope, twin, '201');
    const db = new Database(f.path);
    // Восстанавливаем схему предыдущей версии и заполняем данные, существовавшие до переноса.
    try {
      db.transaction(() => {
        removeRecentSchema(db);
        db.exec(`DROP TRIGGER personal_dispute_keep;
        DROP INDEX reminder_inputs_by_reminder;
        DROP VIEW verified_reminders;
        ALTER TABLE personal_reminder_inputs DROP COLUMN repeated_request;
        ALTER TABLE personal_reminder_parts DROP COLUMN definite_failure;
        ALTER TABLE personal_reminders DROP COLUMN hint_claimed;
        ALTER TABLE personal_reminders DROP COLUMN schedule_key;
        DROP VIEW personal_visible_messages;
        CREATE VIEW personal_visible_messages AS SELECT * FROM messages
          WHERE id NOT IN (SELECT message_id FROM personal_hidden_messages)
          AND id NOT IN (SELECT answer_id FROM departed_profile_answers);
        DROP TABLE connection_source_boundaries;
        DROP TABLE connection_observations;
        DROP TABLE unverified_admin_grants;
        ALTER TABLE chat_connections DROP COLUMN established;
        DROP TABLE personal_dispute_reports;
        DROP TABLE personal_dispute_cases;
        DROP TABLE chat_metrics_publications;
        ALTER TABLE chat_summaries DROP COLUMN retry_after;
        DROP TABLE group_reply_assessments;
        ALTER TABLE queue_jobs DROP COLUMN group_reply_assessment;
        ALTER TABLE chat_controls DROP COLUMN initiative_control_revision;
        DROP TABLE chat_metrics_attempts;
        DROP TABLE chat_metrics_job_events;
        DROP TABLE chat_metrics_buckets;
        DROP TABLE chat_metrics_collection;
        DROP TABLE llm_recovery;
        DROP TABLE questionnaire_presentations;
        DROP TABLE questionnaire_answer_facts;
        DROP TRIGGER questionnaire_invitation_attempt_removed;
        DROP TABLE questionnaire_invitation_parts;
        ALTER TABLE greeting_windows DROP COLUMN invitation_template;
        ALTER TABLE greeting_windows DROP COLUMN invitation_disclosure;
        ALTER TABLE greeting_windows DROP COLUMN invitation_enabled_at;
        ALTER TABLE greeting_windows DROP COLUMN invitation_enabled_from;
        ALTER TABLE greeting_members DROP COLUMN invitation_attempt;
        ALTER TABLE greeting_members DROP COLUMN invitation_participation;
        ALTER TABLE profile_facts DROP COLUMN questionnaire_public_attempt;
        ALTER TABLE queue_jobs DROP COLUMN recap_prompt_id;
        DROP TRIGGER recap_hide_source;
        DROP TABLE recap_clarifications;
        DROP TRIGGER close_questionnaire_proposal;
        ALTER TABLE questionnaire_editor_prompts DROP COLUMN proposal_source_id;
        ALTER TABLE questionnaire_editor_prompts DROP COLUMN editor_message_id;
        ALTER TABLE questionnaire_editor_prompts DROP COLUMN proposal;
        DROP TRIGGER close_paused_resets;
        DROP TABLE paused_reset_requests;
        DROP TABLE questionnaire_removals;
        DROP TRIGGER questionnaire_invalidate_prompts;
        DROP TABLE questionnaire_management_prompts;
        DROP INDEX questionnaire_legacy_receipts;
        ALTER TABLE questionnaire_progress DROP COLUMN legacy_access_prompt_id;
        ALTER TABLE questionnaire_progress DROP COLUMN response_message_id;
        DROP INDEX questionnaire_progress_attempt;
        DROP TABLE personal_reminder_prompts;
        DELETE FROM schema_migrations WHERE version>=45;
        -- Версия 45 переносила цитаты только при наличии старой квитанции.
        INSERT INTO disclosure_versions(version,required_version,provider,data_policy,storage_policy,details_text,details_url,owner_contact,created_at,profile_notice)
        VALUES (1,1,'test','test','test','test','https://example.invalid','test',1,'test');
        INSERT INTO disclosure_publications(chat_id,generation,version,kind,slot,state,delivered_at,receipt)
        SELECT chat_id,generation,1,'introduction',0,'delivered',2,'test' FROM chat_connections;
        UPDATE messages SET purpose='conversation' WHERE id IN (SELECT message_id FROM questionnaire_inputs);`);
        db.prepare(
          "UPDATE questionnaire_progress SET state='completed',answers=? WHERE source_id=?",
        ).run(JSON.stringify({ ...answers, '2': 'Отсутствующая цитата' }), first.id);
        db.prepare(
          "UPDATE questionnaire_progress SET state='completed',answers=? WHERE source_id=?",
        ).run(JSON.stringify(answers), second.id);
        db.prepare('DELETE FROM messages WHERE id=?').run(second.id);
      })();
    } finally {
      db.close();
    }
    await f.reopen();
    const restored = scopeFor(f.storage, group);
    expect(own(f, restored).map(({ value }) => value)).toEqual(['Шахматы', 'Го']);
    expect(own(f, restored, twin)).toEqual([]);
    expect(f.storage.profileFacts.read(restored, alice).facts).toHaveLength(2);
    expect(
      personalDataStore(f.storage).export(restored, alice, Date.now()).questionnaire,
    ).toMatchObject({ questions: [{ answer: 'Шахматы' }, {}, { answer: 'Го' }] });
    const access = lifecycleBackend(f.storage).transaction(restored, (db) =>
      db
        .prepare('SELECT legacy_access_prompt_id FROM questionnaire_progress ORDER BY user_id')
        .all(),
    );
    expect(access).toEqual([{ legacy_access_prompt_id: null }, { legacy_access_prompt_id: null }]);
  } finally {
    await f.close();
  }
});

test('восстановление сохраняет прежнее ограничение, публичную правку и подтверждённое удаление', async () => {
  const f = await profileFixture();
  const backup = f.path + '.backup';
  try {
    const target = await f.chat();
    const direct = await f.chat(alice, [alice]);
    const other = await f.chat(neighbor);
    for (const scope of [target, other]) {
      const { store, id } = await pending(f, scope, alice, '200');
      expect(store.finish(scope, id, 130, answers, () => true)).toBe(true);
    }
    lifecycleBackend(f.storage).transaction(direct, (db) =>
      seedLegacyPrivateForm(db, direct, 130, answers),
    );
    const db = new Database(f.path, { readonly: true });
    try {
      await db.backup(backup);
      const lists = profileCommandStore(f.storage);
      const list = lists.open(
        alice,
        direct,
        target,
        { scope: direct, messageId: '300', at: 140 },
        140,
      )!;
      const [part] = lists.parts(list, [{ first: 1, last: 2 }], 140)!;
      expect(lists.confirm(list, 1, part!.sendId, '301', 140)).toBe(true);
      const edit = (
        messageId: string,
        position: number,
        change: { kind: 'hide' } | { kind: 'correct'; value: string },
      ) => lists.edit(direct, alice, { messageId, position, change, at: 150, replyId: '301' }, 150);
      expect(edit('302', 2, { kind: 'hide' })).toBe('questionnaire');
      expect(edit('303', 1, { kind: 'correct', value: 'Шашки' })).toBe('questionnaire');
      lifecycleBackend(f.storage).transaction(target, (writer) => {
        seedLegacyQuestionnaireRestriction(writer, target, alice, 3, 145);
        const attempt = questionnaireProgressStore(f.storage)
          .participant(target, alice)
          .current(150)!.attempt;
        expect(
          editQuestionnaireAnswer(
            writer,
            target,
            alice,
            attempt,
            revision(target),
            1,
            'Шашки',
            { scope: target, messageId: '204', at: 149 },
            150,
          ),
        ).toBe(true);
      });
      lifecycleBackend(f.storage).transaction(target, (writer) =>
        writer
          .prepare(
            `INSERT INTO questionnaire_presentations(chat_id,generation,user_id,attempt,prompt_message_id,event_id,state)
        SELECT chat_id,generation,user_id,attempt,202,203,'sending' FROM questionnaire_progress
        WHERE chat_id=? AND user_id=?`,
          )
          .run(target.chatId, alice),
      );
      const privacy = personalDataStore(f.storage);
      const current = privacy.export(target, alice, 151);
      expect(current.questionnaire?.questions.map(({ answer }) => answer)).toEqual([
        'Шашки',
        null,
        'Го',
      ]);
      expect(current.facts).toMatchObject([
        { value: 'Го', visibility: 'bot' },
        { value: 'Шашки', visibility: 'chat' },
      ]);
      expect(current.facts).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ value: 'Шахматы' })]),
      );
      const stage = new Database(backup);
      stage.pragma('foreign_keys=ON');
      try {
        reconcileStagedPersonalData(stage, db, 151);
        const copy = await openStorage(backup);
        try {
          const restored = personalDataStore(copy).export(scopeFor(copy, group), alice, 151);
          expect(restored.questionnaire?.questions).toEqual(current.questionnaire?.questions);
          expect(restored.questionnaire?.presentation).toBeUndefined();
          expect(stage.prepare('SELECT state FROM questionnaire_presentations').all()).toEqual([]);
          expect(
            stage
              .prepare(
                'SELECT receipt,expires_at FROM questionnaire_management_prompts WHERE receipt=202',
              )
              .get(),
          ).toEqual({ receipt: 202, expires_at: 0 });
          expect(restored.facts).toEqual(current.facts);
          const scope = scopeFor(copy, group);
          expect(questionnaireViewStore(copy).read(scope, scope, twin, alice, 151)?.pairs).toEqual([
            { question, answer: 'Шашки' },
          ]);
          expect(copy.profileFacts.cardFacts(scope, alice)).toMatchObject([
            { value: { value: 'Шашки' } },
          ]);
        } finally {
          await copy.close();
        }
        const operation = privacy.requestDeletion(target, alice, 'delete-067', 152);
        expect(privacy.confirmDeletion(target, alice, operation.code, 153)).toBe(true);
        reconcileStagedPersonalData(stage, db, 154);
        expect(
          stage.prepare('SELECT * FROM questionnaire_answer_facts WHERE chat_id=?').all(group),
        ).toEqual([]);
        expect(
          stage.prepare('SELECT * FROM questionnaire_progress WHERE chat_id=?').all(group),
        ).toEqual([]);
        expect(
          stage.prepare('SELECT * FROM questionnaire_presentations WHERE chat_id=?').all(group),
        ).toEqual([]);
        expect(stage.prepare('SELECT * FROM profile_facts WHERE chat_id=?').all(group)).toEqual([]);
        expect(stage.pragma('foreign_key_check')).toEqual([]);
      } finally {
        stage.close();
      }
      for (const scope of [direct, other])
        expect(
          privacy.export(scope, alice, 154).questionnaire?.questions.map(({ answer }) => answer),
        ).toEqual(['Шахматы', null, 'Го']);
    } finally {
      db.close();
    }
  } finally {
    await f.close();
  }
});

test('схема 60 сохраняет публичное, личное и неопределённое происхождение по каждой позиции', async () => {
  const f = await profileFixture();
  try {
    const target = await f.chat();
    const other = await f.chat(neighbor);
    const direct = await f.chat(alice, [alice]);
    for (const scope of [target, other]) {
      const { store, id } = await pending(f, scope, alice, '200');
      expect(store.finish(scope, id, 130, answers, () => true)).toBe(true);
    }
    const legacy = new Database(f.path);
    try {
      seedLegacyPrivateForm(legacy, direct, 130, { '1': 'Имя из лички' });
      seedLegacyQuestionnaireRestriction(legacy, target, alice, 3, 145);
      seedLegacyQuestionnaireRestriction(legacy, other, alice, 1, 145, 'unknown');
      removeRecentSchema(legacy);
      legacy.exec(`ALTER TABLE chat_summaries DROP COLUMN retry_after;
        DROP TABLE group_reply_assessments;
        ALTER TABLE queue_jobs DROP COLUMN group_reply_assessment;
        ALTER TABLE chat_controls DROP COLUMN initiative_control_revision;
        DROP TRIGGER questionnaire_invitation_attempt_removed;
        DROP TABLE questionnaire_invitation_parts;
        ALTER TABLE greeting_windows DROP COLUMN invitation_template;
        ALTER TABLE greeting_windows DROP COLUMN invitation_disclosure;
        ALTER TABLE greeting_windows DROP COLUMN invitation_enabled_at;
        ALTER TABLE greeting_windows DROP COLUMN invitation_enabled_from;
        ALTER TABLE greeting_members DROP COLUMN invitation_attempt;
        ALTER TABLE greeting_members DROP COLUMN invitation_participation;
        ALTER TABLE profile_facts DROP COLUMN questionnaire_public_attempt;
        DROP TABLE personal_reminder_prompts;
        DELETE FROM schema_migrations WHERE version>=61;`);
    } finally {
      legacy.close();
    }
    await f.reopen();
    const first = scopeFor(f.storage, group);
    const second = scopeFor(f.storage, neighbor);
    const views = questionnaireViewStore(f.storage);
    expect(views.read(first, first, twin, alice, 150)?.pairs).toEqual([
      { question, answer: 'Шахматы' },
    ]);
    expect(views.read(second, second, twin, alice, 150)?.pairs).toEqual([
      { question, answer: 'Го' },
    ]);
    expect(views.read(first, second, twin, alice, 150)).toBeNull();
    expect(
      personalDataStore(f.storage).export(scopeFor(f.storage, alice), alice, 150).questionnaire
        ?.questions[0]?.answer,
    ).toBe('Имя из лички');
    expect(f.storage.profileFacts.read(first, alice).facts.map(({ value }) => value)).toEqual([
      'Шахматы',
    ]);
    expect(f.storage.profileFacts.cardFacts(second, alice).map(({ value }) => value.value)).toEqual(
      ['Го'],
    );
  } finally {
    await f.close();
  }
});

test('копия получает публичную правку и ответ на пропущенный при заполнении вопрос', async () => {
  const f = await profileFixture();
  try {
    const target = await f.chat();
    const { store, id, actor } = await pending(f, target, alice, '200');
    expect(store.finish(target, id, 130, answers, () => true)).toBe(true);
    const live = new Database(f.path, { readonly: true });
    try {
      const path = f.path + '.before-edit';
      await live.backup(path);
      const manage = questionnaireManagementStore(f.storage);
      const attempt = actor.current(131)!.attempt;
      expect(
        manage.remember(
          target,
          alice,
          attempt,
          {
            messageId: '301',
            userId: 'vk:-314',
            authorName: 'Пенёк',
            text: 'Список',
            timestamp: 140,
          },
          1,
          3,
          140,
        ),
      ).toBe(true);
      expect(manage.reply(target, alice, 301, 302, '2 Казань', 150, 150)).toContain('сохранён');
      expect(manage.reply(target, alice, 301, 302, '2 Повтор', 150, 150)).toBeNull();
      expect(manage.reply(target, alice, 301, 303, '1 Шашки', 151, 151)).toContain('сохранён');
      expect(
        manage.remember(
          target,
          alice,
          attempt,
          {
            messageId: '401',
            userId: 'vk:-314',
            authorName: 'Пенёк',
            text: 'Часть с третьим вопросом',
            timestamp: 152,
          },
          3,
          3,
          152,
        ),
      ).toBe(true);
      expect(manage.reply(target, alice, 401, 402, '2 Неверная часть', 153, 153)).toContain(
        'нужным вопросом',
      );
      const stage = new Database(path);
      try {
        stage.pragma('foreign_keys=ON');
        reconcileStagedPersonalData(stage, live, 155);
        expect(stage.prepare('SELECT value FROM profile_facts ORDER BY id').pluck().all()).toEqual(
          expect.arrayContaining(['Казань', 'Шашки']),
        );
        expect(stage.prepare('SELECT count(*) FROM questionnaire_answer_facts').pluck().get()).toBe(
          3,
        );
        expect(stage.pragma('foreign_key_check')).toEqual([]);
        expect(
          stage
            .prepare(
              'SELECT user_id,expires_at FROM questionnaire_management_prompts WHERE receipt=301',
            )
            .get(),
        ).toEqual({ user_id: null, expires_at: 0 });
        const deletion = manage.open(target, alice, 304, 155, 155);
        if (!deletion || deletion === 'submitted') throw Error('Нет ручной анкеты');
        expect(
          manage.remember(
            target,
            alice,
            attempt,
            {
              messageId: '304',
              userId: 'vk:-314',
              authorName: 'Пенёк',
              text: 'Удалить?',
              timestamp: 156,
            },
            0,
            0,
            156,
            'delete',
            deletion.revision,
          ),
        ).toBe(true);
        expect(manage.reply(target, alice, 304, 305, 'Удалить', 157, 157)).toContain(
          'Анкета удалена',
        );
        const fresh = await pending(f, target, alice, '306');
        expect(fresh.store.finish(target, fresh.id, 159, { '1': 'Го' }, () => true)).toBe(true);
        reconcileStagedPersonalData(stage, live, 160);
        expect(
          stage.prepare('SELECT value FROM profile_facts WHERE chat_id=?').pluck().all(group),
        ).toEqual(['Го']);
        expect(
          stage
            .prepare('SELECT attempt FROM questionnaire_progress WHERE chat_id=?')
            .pluck()
            .get(group),
        ).toBe(fresh.actor.current(160)!.attempt);
        expect(
          stage.prepare('SELECT * FROM questionnaire_progress WHERE attempt=?').all(attempt),
        ).toEqual([]);
        expect(
          stage
            .prepare('SELECT count(*) FROM questionnaire_removals WHERE attempt=?')
            .pluck()
            .get(attempt),
        ).toBe(1);
        expect(own(f, target)).toMatchObject([{ value: 'Го' }]);
      } finally {
        stage.close();
      }
    } finally {
      live.close();
    }
  } finally {
    await f.close();
  }
});

test('уход закрывает анкету, ранний возврат сохраняет ответы, очистка по сроку удаляет их', async () => {
  const f = await profileFixture();
  try {
    const scope = await f.chat();
    const { store, id } = await pending(f, scope, alice, '200');
    expect(store.finish(scope, id, 130, answers, () => true)).toBe(true);
    const registry = participantRegistryStore(f.storage);
    const privacy = personalDataStore(f.storage);
    const event = (change: 'left' | 'joined', timestamp: number) =>
      registry.observe(scope, {
        kind: 'membership',
        chatId: scope.chatId,
        change,
        timestamp,
        eventId: String(timestamp),
        subjectId: alice,
        actorId: alice,
      });
    const leftAt = Date.now() - 1000;
    expect(event('left', leftAt)).toBe(true);
    expect(own(f, scope)).toEqual([]);
    expect(privacy.export(scope, alice, leftAt + 1).questionnaire?.questions[0]?.answer).toBe(
      'Шахматы',
    );
    expect(event('joined', leftAt + 2)).toBe(true);
    expect(own(f, scope)).toHaveLength(2);
    expect(event('left', leftAt + 3)).toBe(true);
    expect(registry.purgeDeparted(leftAt + 3 + departureGraceMs)).toBe(1);
    expect(privacy.export(scope, alice, leftAt + 3 + departureGraceMs).questionnaire).toBeNull();
    expect(
      lifecycleBackend(f.storage).transaction(scope, (db) =>
        db.prepare("SELECT attempt FROM questionnaire_progress WHERE state='completed'").all(),
      ),
    ).toEqual([]);
  } finally {
    await f.close();
  }
});
