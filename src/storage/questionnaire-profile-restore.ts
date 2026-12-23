import type { Database } from 'better-sqlite3';
import { legacyPublicQuestionnaireAnswers } from './migrations/061-questionnaire-public-answers';
import { eraseQuestionnaireAttempt } from './questionnaire-management-store';

const subject =
  'chat_id=@chat_id AND generation=@generation AND user_id=@user_id AND attempt=@attempt';
const field =
  'chat_id=@chat_id AND generation=@generation AND user_id=@user_id AND field_key=@field_key';

interface Attempt {
  readonly chat_id: string;
  readonly generation: number;
  readonly user_id: string;
  readonly attempt: string;
}
interface Binding extends Attempt {
  readonly field_key: string;
  readonly fact_id: number;
}
interface FactVersion {
  readonly id: number;
  readonly questionnaire_public_attempt?: string | null;
}

export function reconcileStagedQuestionnaires(staged: Database, newer: Database) {
  reconcileSubmissions(staged, newer);
  if (
    !newer
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='questionnaire_answer_facts'",
      )
      .get()
  )
    return;
  const rememberReceipt = staged.prepare(`INSERT OR IGNORE INTO questionnaire_management_prompts
    (chat_id,generation,receipt,first_position,last_position,expires_at)
    SELECT chat_id,generation,@receipt,0,0,0 FROM chat_connections WHERE chat_id=@chat_id AND generation=@generation`);
  function ignoreReceipts(sql: string) {
    for (const row of newer.prepare(sql).iterate() as Iterable<object>) rememberReceipt.run(row);
  }
  if (
    newer.prepare("SELECT 1 FROM sqlite_schema WHERE name='questionnaire_management_prompts'").get()
  )
    ignoreReceipts('SELECT chat_id,generation,receipt FROM questionnaire_management_prompts');
  // Снимок может предшествовать доставке последнего вопроса старой версии.
  if (newer.prepare("SELECT 1 FROM sqlite_schema WHERE name='questionnaire_access'").get())
    ignoreReceipts(
      'SELECT chat_id,generation,prompt_message_id AS receipt FROM questionnaire_access WHERE prompt_message_id IS NOT NULL',
    );
  else if (
    newer
      .prepare(
        "SELECT 1 FROM pragma_table_info('questionnaire_progress') WHERE name='legacy_access_prompt_id'",
      )
      .get()
  )
    ignoreReceipts(
      'SELECT chat_id,generation,legacy_access_prompt_id AS receipt FROM questionnaire_progress WHERE legacy_access_prompt_id IS NOT NULL',
    );
  if (newer.prepare("SELECT 1 FROM sqlite_schema WHERE name='questionnaire_removals'").get()) {
    const copy = staged.prepare(`INSERT OR IGNORE INTO questionnaire_removals
      SELECT chat_id,generation,@user_id,@attempt,@removed_at,@event_id FROM chat_connections WHERE chat_id=@chat_id AND generation=@generation`);
    const previous = staged.prepare(`SELECT 1 FROM questionnaire_progress WHERE ${subject}`);
    const replacement =
      newer.prepare(`SELECT * FROM questionnaire_progress WHERE chat_id=@chat_id AND generation=@generation
      AND user_id=@user_id AND attempt<>@attempt AND state='completed'`);
    const adopt =
      staged.prepare(`INSERT INTO questionnaire_progress(chat_id,generation,user_id,attempt,presentation,template,
      state,shown_at,response_message_id,legacy_access_prompt_id) VALUES(@chat_id,@generation,@user_id,@attempt,@presentation,
      @template,'completed',@shown_at,@response_message_id,@legacy_access_prompt_id)`);
    for (const row of newer
      .prepare('SELECT * FROM questionnaire_removals')
      .iterate() as Iterable<Attempt>) {
      copy.run(row);
      const replacing = previous.get(row) && replacement.get(row);
      eraseQuestionnaireAttempt(staged, row.chat_id, row.generation, row.user_id, row.attempt);
      if (replacing) adopt.run(replacing);
    }
  }
  const legacyGrants = newer
    .prepare(
      "SELECT 1 FROM pragma_table_info('profile_facts') WHERE name='questionnaire_public_attempt'",
    )
    .get()
    ? undefined
    : new Map(
        (
          newer.prepare(legacyPublicQuestionnaireAnswers).all() as { id: number; attempt: string }[]
        ).map(({ id, attempt }) => [id, attempt]),
      );
  const withGrant = <T extends FactVersion>(row: T) => ({
    ...row,
    questionnaire_public_attempt:
      legacyGrants?.get(row.id) ?? row.questionnaire_public_attempt ?? null,
  });
  const latestBinding =
    newer.prepare(`SELECT f.* FROM questionnaire_answer_facts b JOIN profile_facts f ON f.id=b.fact_id
     WHERE (b.chat_id,b.generation,b.user_id,b.attempt,b.field_key)=(@chat_id,@generation,@user_id,@attempt,@field_key)`);
  const latestEdits = newer.prepare(`SELECT * FROM profile_facts WHERE ${field} AND id<>@fact_id
    AND source_kind='self' AND source_user_id=@user_id
    ORDER BY id`);
  const clearEdits = staged.prepare(`DELETE FROM profile_facts WHERE ${field} AND id<>@fact_id`);
  const clearOriginal = staged.prepare('DELETE FROM profile_facts WHERE id=?');
  const restoreGrant = staged.prepare(`UPDATE profile_facts SET visibility=@visibility,
    questionnaire_public_attempt=CASE
      WHEN value=@value AND event_key IS @event_key AND source_at IS @source_at
        AND source_message_id IS @source_message_id THEN @questionnaire_public_attempt END
    WHERE id=@saved`);
  const copyEdit = staged.prepare(`INSERT INTO profile_facts(
    chat_id,user_id,field_key,value,source_kind,source_user_id,source_message_id,source_note,
    reliability,visibility,created_at,updated_at,generation,source_at,event_key,interest_key,change_kind,questionnaire_public_attempt
  ) VALUES(@chat_id,@user_id,@field_key,@value,'self',@user_id,@source_message_id,NULL,
    @reliability,@visibility,@created_at,@updated_at,@generation,@source_at,@event_key,'',@change_kind,@questionnaire_public_attempt)`);
  const updateProfile =
    staged.prepare(`UPDATE participant_profiles SET updated_at=max(updated_at,@updated_at)
    WHERE chat_id=@chat_id AND user_id=@user_id`);
  // Пропуск мог получить первый ответ уже после создания копии.
  const additions =
    newer.prepare(`SELECT f.*, b.attempt,b.template_key,b.template_revision,b.position,b.question,b.fact_id
    FROM questionnaire_answer_facts b JOIN profile_facts f ON f.id=b.fact_id
    WHERE b.chat_id=@chat_id AND b.generation=@generation AND b.user_id=@user_id AND b.attempt=@attempt`);
  const known = staged.prepare(
    `SELECT 1 FROM questionnaire_answer_facts WHERE ${subject} AND field_key=@field_key`,
  );
  const original =
    staged.prepare(`INSERT INTO profile_facts(chat_id,user_id,field_key,value,source_kind,
    source_user_id,source_message_id,reliability,visibility,created_at,updated_at,generation,source_at,event_key,
    questionnaire_public_attempt)
    VALUES(@chat_id,@user_id,@field_key,@value,'self',@user_id,@source_message_id,'confirmed',@visibility,
      @created_at,@updated_at,@generation,@source_at,@event_key,@questionnaire_public_attempt)`);
  const bind =
    staged.prepare(`INSERT INTO questionnaire_answer_facts VALUES(@chat_id,@generation,@user_id,@attempt,
    @template_key,@template_revision,@position,@question,@field_key,@fact_id)`);
  for (const attempt of staged
    .prepare("SELECT * FROM questionnaire_progress WHERE state='completed'")
    .all() as Attempt[]) {
    for (const row of additions.iterate(attempt) as Iterable<Binding & FactVersion>) {
      if (known.get(row)) continue;
      staged
        .prepare(
          `INSERT INTO participant_profiles(chat_id,user_id,created_at,updated_at)
        VALUES(@chat_id,@user_id,@created_at,@updated_at) ON CONFLICT DO NOTHING`,
        )
        .run(row);
      bind.run({ ...row, fact_id: original.run(withGrant(row)).lastInsertRowid });
      updateProfile.run(row);
    }
  }
  for (const saved of staged
    .prepare('SELECT * FROM questionnaire_answer_facts')
    .all() as Binding[]) {
    clearEdits.run(saved);
    const current = latestBinding.get(saved) as FactVersion | undefined;
    if (!current) {
      clearOriginal.run(saved.fact_id);
      continue;
    }
    restoreGrant.run({ ...withGrant(current), saved: saved.fact_id });
    for (const edit of latestEdits.iterate({
      ...saved,
      fact_id: current.id,
    }) as Iterable<FactVersion>) {
      copyEdit.run(withGrant(edit));
      updateProfile.run(edit);
    }
  }

  const presentationReceipts =
    'SELECT chat_id,generation,prompt_message_id AS receipt FROM questionnaire_presentations WHERE prompt_message_id IS NOT NULL';
  for (const row of staged.prepare(presentationReceipts).all()) rememberReceipt.run(row);
  if (newer.prepare("SELECT 1 FROM sqlite_schema WHERE name='questionnaire_presentations'").get())
    ignoreReceipts(presentationReceipts);
  staged.exec('DELETE FROM questionnaire_presentations');
}

// Старую копию нельзя использовать, чтобы вернуть удалённое поле либо отменить скрытие.
function reconcileSubmissions(staged: Database, newer: Database) {
  if (
    !staged.prepare("SELECT 1 FROM sqlite_schema WHERE name='submitted_questionnaire_fields'").get()
  )
    return;
  if (
    !newer.prepare("SELECT 1 FROM sqlite_schema WHERE name='submitted_questionnaire_fields'").get()
  ) {
    staged.exec('DELETE FROM submitted_questionnaire_fields');
    return;
  }
  const entries = staged
    .prepare(
      `SELECT f.id, f.user_id, f.chat_id, f.generation, f.source_message_id, f.field_key, f.value FROM submitted_questionnaire_fields b JOIN profile_facts f ON b.fact_id=f.id`,
    )
    .all() as { id: number }[];
  const present =
    newer.prepare(`SELECT 1 FROM profile_facts f JOIN submitted_questionnaire_fields b ON b.fact_id=f.id
 WHERE f.id=@id AND f.user_id=@user_id AND f.chat_id=@chat_id AND f.generation=@generation
 AND f.source_message_id=@source_message_id AND f.field_key=@field_key AND f.value=@value
 AND NOT EXISTS(SELECT 1 FROM profile_facts e WHERE e.chat_id=f.chat_id AND e.generation=f.generation AND e.user_id=f.user_id AND e.field_key=f.field_key AND e.interest_key=f.interest_key AND e.id>f.id AND e.change_kind<>'visibility')`);
  // Сверяем действующее ограничение в том же порядке, что и в карточке.
  // Если оно уже применено в копии, сохраняем связь скрытого поля с анкетой.
  function restriction(db: Database) {
    const read = db.prepare(`SELECT e.id,e.visibility FROM profile_facts f JOIN profile_facts e
      ON e.chat_id=f.chat_id AND e.generation=f.generation AND e.user_id=f.user_id
        AND e.field_key=f.field_key AND e.interest_key=f.interest_key
      WHERE f.id=? AND e.change_kind='visibility'
      ORDER BY e.source_at DESC,e.event_key COLLATE BINARY DESC,e.id LIMIT 1`);
    return (id: number) => read.get(id) as { id: number; visibility: string } | undefined;
  }
  const current = restriction(newer);
  const snapshot = restriction(staged);
  const remove = staged.prepare('DELETE FROM submitted_questionnaire_fields WHERE fact_id=@id');
  for (const entry of entries) {
    const rule = current(entry.id);
    if (!present.get(entry)) remove.run(entry);
    else if (rule && rule.visibility !== 'chat') {
      const previous = snapshot(entry.id);
      if (previous?.id !== rule.id || previous.visibility !== rule.visibility) remove.run(entry);
    }
  }
}
