import { restorePrivateReminders } from './private-context-restore';
import type { Database } from 'better-sqlite3';
import { restoreDelegationOperations } from './delegation-operations';
import { reconcileGroupReplyAssessments } from './group-reply-gate-store';
import { restoreRestrictions } from './restore-restrictions';
import { revokeArchivedActions } from './restore-actions';
import { matchingColumns } from './database-restore';

function reconcileReminders(staged: Database, newer: Database) {
  const reminderColumns = matchingColumns(staged, newer, 'personal_reminders');
  const partColumns = matchingColumns(staged, newer, 'personal_reminder_parts');
  const find = newer
    .prepare(
      `SELECT ${reminderColumns.join(',')} FROM personal_reminders WHERE id=? AND chat_id=? AND generation=?`,
    )
    .raw();
  const parts = newer
    .prepare(`SELECT ${partColumns.join(',')} FROM personal_reminder_parts WHERE reminder_id=?`)
    .raw();
  const insert = staged.prepare(
    `INSERT INTO personal_reminders(${reminderColumns.join(',')})
     VALUES (${reminderColumns.map(() => '?').join(',')})`,
  );
  const insertPart = staged.prepare(
    `INSERT INTO personal_reminder_parts(${partColumns.join(',')})
     VALUES (${partColumns.map(() => '?').join(',')})`,
  );
  const hasPrompts = newer
    .prepare("SELECT 1 FROM sqlite_schema WHERE name='personal_reminder_prompts'")
    .get();
  const prompt = hasPrompts
    ? newer.prepare('SELECT revision,message_id FROM personal_reminder_prompts WHERE reminder_id=?')
    : undefined;
  const insertPrompt = staged.prepare(
    'INSERT INTO personal_reminder_prompts(reminder_id,revision,message_id) VALUES(?,?,?)',
  );
  const remove = staged.prepare('DELETE FROM personal_reminders WHERE id=?');
  for (const saved of staged
    .prepare('SELECT id,chat_id,generation FROM personal_reminders')
    .all() as { id: number; chat_id: string; generation: number }[]) {
    const current = find.get(saved.id, saved.chat_id, saved.generation) as unknown[] | undefined;
    remove.run(saved.id);
    if (!current) continue;
    insert.run(...current);
    const question = prompt?.get(saved.id) as
      { revision: number; message_id: string | null } | undefined;
    if (question) insertPrompt.run(saved.id, question.revision, question.message_id);
    for (const part of parts.iterate(saved.id) as Iterable<unknown[]>) insertPart.run(...part);
  }
}

function reconcileInvitationAuthors(staged: Database, newer: Database) {
  const current = newer
    .prepare("SELECT 1 FROM sqlite_schema WHERE name='questionnaire_invitation_parts'")
    .get()
    ? newer.prepare(`SELECT m.invitation_attempt AS attempt
      FROM questionnaire_invitation_parts p JOIN greeting_windows w ON w.id=p.window_id
      JOIN greeting_members m ON m.window_id=w.id
      WHERE (p.send_id,p.receipt,w.chat_id,w.generation,m.user_id,m.invitation_participation)=
        (@sendId,@receipt,@chat,@generation,@user,@participation) AND p.state='delivered'`)
    : undefined;
  const update = staged.prepare(`UPDATE greeting_members SET invitation_attempt=@attempt
    WHERE window_id=@id AND user_id=@user`);
  for (const saved of staged
    .prepare(
      `SELECT w.id,w.chat_id AS chat,w.generation,p.send_id AS sendId,
    p.receipt,m.user_id AS user,m.invitation_participation AS participation
    FROM questionnaire_invitation_parts p JOIN greeting_windows w ON w.id=p.window_id
    JOIN greeting_members m ON m.window_id=w.id
    WHERE p.stage='questions' AND p.state='delivered' AND m.invitation_participation IS NOT NULL`,
    )
    .all() as object[]) {
    const live = current?.get(saved) as { attempt: string | null } | undefined;
    update.run({ ...saved, attempt: live ? live.attempt : 'restored' });
  }
}

// Снимок не подтверждает ни действительность ссылки, ни отсутствие более поздних расходов.
function reconcileSearch(staged: Database, newer: Database) {
  const present = (db: Database, table: string) =>
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
  if (present(staged, 'shown_selections')) {
    const current = present(newer, 'shown_selections')
      ? newer.prepare(`SELECT 1 FROM shown_selections WHERE answer_id=@answer_id AND question_id=@question_id
        AND chat_id=@chat_id AND generation=@generation AND items=@items`)
      : undefined;
    const forget = staged.prepare('DELETE FROM shown_selections WHERE answer_id=?');
    for (const row of staged.prepare('SELECT * FROM shown_selections').all() as {
      answer_id: number;
    }[]) {
      if (!current?.get(row)) forget.run(row.answer_id);
    }
  }
  if (present(staged, 'web_product_lists')) {
    const current = present(newer, 'web_product_lists')
      ? newer.prepare(`SELECT 1 FROM web_product_lists WHERE answer_id=@answer_id AND question_id=@question_id
        AND chat_id=@chat_id AND generation=@generation AND selection=@selection`)
      : undefined;
    const forget = staged.prepare('DELETE FROM web_product_lists WHERE answer_id=?');
    for (const row of staged
      .prepare('SELECT answer_id,question_id,chat_id,generation,selection FROM web_product_lists')
      .all() as { answer_id: number }[]) {
      if (!current?.get(row)) forget.run(row.answer_id);
    }
  }
  if (!present(staged, 'search_research_charges')) return;
  const trusted = present(newer, 'search_research_charges');
  const check = trusted
    ? newer.prepare(`SELECT 1 FROM search_research_charges
    WHERE id=@id AND attempted_at=@attempted_at AND reserved=@reserved AND (@spent IS NULL OR spent=@spent)`)
    : undefined;
  const suspend = staged.prepare(
    'INSERT OR IGNORE INTO search_research_unverified VALUES(@id,@attempted_at,@reserved,@settled_at,@spent)',
  );
  if (trusted)
    for (const row of newer
      .prepare('SELECT * FROM search_research_unverified')
      .iterate() as Iterable<object>)
      suspend.run(row);
  for (const row of staged
    .prepare('SELECT id,attempted_at,reserved,spent,settled_at FROM search_research_charges')
    .all() as object[])
    if (!check?.get(row)) suspend.run(row);
  staged.exec('DELETE FROM search_research_requests; DELETE FROM search_research_charges');
  if (!trusted) return;
  const charge =
    staged.prepare(`INSERT INTO search_research_charges(id,generation,attempted_at,reserved,settled_at,spent)
    VALUES(@id,(SELECT generation FROM chat_connections WHERE generation=@generation),@attempted_at,@reserved,@settled_at,@spent)`);
  for (const row of newer
    .prepare('SELECT * FROM search_research_charges')
    .iterate() as Iterable<object>)
    charge.run(row);
  // Переносим отметку попытки только для того же вопроса. Статус доступен,
  // только когда и в архиве, и в свежей БД есть тот же подтверждённый ответ.
  const request =
    staged.prepare(`INSERT INTO search_research_requests(question_id,chat_id,generation,charge_id,provider_id,answer_id)
    SELECT q.id,q.chat_id,c.generation,@charge_id,CASE WHEN a.id IS NOT NULL THEN @provider_id END,a.id
    FROM personal_visible_messages q JOIN chat_connections c USING(chat_id)
    LEFT JOIN personal_visible_messages a ON a.id=@answer_id AND a.chat_id=q.chat_id AND a.role='assistant'
      AND a.platform_message_id=@answer
    WHERE q.id=@question_id AND q.platform_message_id=@question AND q.role='user' AND q.user_id=@author
      AND q.chat_id=@chat_id AND c.generation=@generation`);
  const fresh =
    newer.prepare(`SELECT r.*,q.platform_message_id AS question,q.user_id AS author,a.platform_message_id AS answer
    FROM search_research_requests r JOIN personal_visible_messages q ON q.id=r.question_id
    LEFT JOIN personal_visible_messages a ON a.id=r.answer_id`);
  for (const row of fresh.iterate() as Iterable<object>) request.run(row);
}

// Copy only proven, unstarted work. Never restart a publication from an older delivery receipt.
function hasAuthorControls(db: Database) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='author_work_pauses'").get();
}

// Снимок и рабочая база могут находиться по разные стороны просьбы о паузе.
// До первого плана у задания ещё нет трассировки, защищающей от повтора.
const heldByAuthor = `SELECT job_id FROM author_work_pauses
  UNION SELECT job_id FROM author_work_checks UNION SELECT reply_job FROM author_work_checks`;

export function reconcileRestoredWork(staged: Database, newer: Database, now: number) {
  // Старая копия не доказывает, что за время после неё не ответили на вопрос.
  if (staged.prepare("SELECT 1 FROM sqlite_schema WHERE name='group_choices'").get())
    staged.exec('DELETE FROM group_choices WHERE consumed IS NULL');
  // Снимок не доказывает актуальность черновиков и квитанций после даты копии.
  if (hasAuthorControls(staged))
    staged.exec(`UPDATE queue_jobs SET state='terminal',outcome='interrupted',owner=NULL
      WHERE id IN (${heldByAuthor});
      DELETE FROM author_work_checks; DELETE FROM author_work_links; DELETE FROM author_work_pauses;`);
  if (staged.prepare("SELECT 1 FROM sqlite_schema WHERE name='long_tasks'").get())
    staged.exec('DELETE FROM long_tasks');
  revokeArchivedActions(staged, newer);
  restoreRestrictions(staged, newer, now);
  const waiting = newer
    .prepare(
      `SELECT j.id,j.chat_id,j.generation,j.message_id,m.platform_message_id
    FROM queue_jobs j JOIN personal_visible_messages m ON m.id=j.message_id
    LEFT JOIN history_retention_boundaries b USING(chat_id,generation)
    WHERE j.state='queued' AND j.expires_at>@now AND m.id>coalesce(b.cleared_through,0)
      AND m.timestamp>coalesce(b.expired_through,-1)
      ${hasAuthorControls(newer) ? `AND j.id NOT IN (${heldByAuthor})` : ''}
      AND NOT EXISTS(SELECT 1 FROM response_traces t WHERE t.job_id=j.id)
      AND NOT EXISTS(SELECT 1 FROM chat_metrics_publications p WHERE p.job_id=j.id AND (p.confirmed=1 OR p.finished=1))`,
    )
    .raw();
  staged.exec(
    'CREATE TEMP TABLE restore_waiting(id INTEGER PRIMARY KEY,chat_id TEXT,generation INTEGER,message_id INTEGER,platform_message_id TEXT)',
  );
  const remember = staged.prepare('INSERT INTO restore_waiting VALUES(?,?,?,?,?)');
  for (const row of waiting.iterate({ now }) as Iterable<unknown[]>) remember.run(...row);
  staged
    .prepare(
      `UPDATE queue_jobs AS j SET state='terminal',outcome='interrupted',owner=NULL
    WHERE state='running' OR (state='queued' AND (expires_at<=? OR NOT EXISTS(
      SELECT 1 FROM restore_waiting w JOIN personal_visible_messages m ON m.id=w.message_id
      WHERE w.id=j.id AND w.chat_id=j.chat_id AND w.generation=j.generation AND w.message_id=j.message_id
      AND w.platform_message_id=m.platform_message_id)))`,
    )
    .run(now);
  staged.exec(`DROP TABLE temp.restore_waiting;
    DELETE FROM greeting_candidates;
    UPDATE greeting_windows SET state='skipped' WHERE state='waiting';
    UPDATE greeting_windows SET state='unknown' WHERE state='dispatching';
    UPDATE greeting_windows SET invitation_state='skipped' WHERE invitation_state='waiting';
    UPDATE greeting_windows SET invitation_state='unknown' WHERE invitation_state='dispatching';
    UPDATE questionnaire_invitation_parts SET state='unknown',next_check_at=NULL WHERE state IN ('sending','unknown');
    DELETE FROM autonomous_questions;
    UPDATE history_clear_requests SET state='invalidated' WHERE state='pending';`);
  if (staged.prepare("SELECT 1 FROM sqlite_schema WHERE name='recap_requests'").get())
    staged.exec('DELETE FROM recap_requests');
  if (staged.prepare("SELECT 1 FROM sqlite_schema WHERE name='semantic_history_state'").get())
    staged.exec('DELETE FROM semantic_history_state');
  if (staged.prepare("SELECT 1 FROM sqlite_schema WHERE name='speech_jobs'").get())
    staged.exec('DELETE FROM speech_jobs WHERE confirmed=0');
  // Ожидающий выбор места доставки после восстановления уже нельзя считать актуальным.
  if (staged.prepare("SELECT 1 FROM sqlite_schema WHERE name='reminder_destinations'").get()) {
    staged.exec('DELETE FROM reminder_destinations');
    const current = newer
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='reminder_destinations'")
      .get()
      ? newer.prepare(`SELECT 1 FROM group_reminders WHERE id=@id AND chat_id=@chat_id AND generation=@generation
        AND author_id=@author_id AND origin_event=@origin_event AND personal_reply=@personal_reply
        AND request_digest=@request_digest AND reply_sources=@reply_sources AND send_id=@send_id AND due_at=@due_at AND text=@text
        AND state='pending' AND attempted_at IS NULL`)
      : undefined;
    const forget = staged.prepare('DELETE FROM group_reminders WHERE id=?');
    for (const row of staged
      .prepare(
        "SELECT * FROM group_reminders WHERE personal_reply IS NOT NULL AND state IN ('draft','pending','sending','unknown')",
      )
      .all() as { id: number; state: string }[]) {
      if (row.state !== 'pending' || !current?.get(row)) forget.run(row.id);
    }
  }
  reconcileReminders(staged, newer);
  restorePrivateReminders(staged, newer);
  reconcileInvitationAuthors(staged, newer);
  reconcileSearch(staged, newer);
  restoreDelegationOperations(staged, newer);
  reconcileGroupReplyAssessments(staged, newer);
}
