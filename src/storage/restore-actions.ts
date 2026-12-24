import type { Database } from 'better-sqlite3';

/** Только восстановление архивной копии. При штатном перезапуске голосование и квитанции остаются в БД. */
export function revokeArchivedActions(staged: Database, newer: Database) {
  const exists = (name: string) =>
    staged.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
  // Решение из архивного вопроса нельзя подтвердить. Расписание возобновляет администратор.
  if (exists('command_requests')) staged.exec('DELETE FROM command_requests');
  if (exists('birthday_schedules'))
    staged.exec('UPDATE birthday_schedules SET enabled_at=NULL,revision=revision+1,next_check=0');
  const targets: string[] = [];
  if (exists('chat_polls')) targets.push('SELECT answer_id AS id FROM chat_polls');
  if (exists('pin_requests')) targets.push('SELECT prompt_id AS id FROM pin_requests');
  if (exists('ordinary_replies')) targets.push('SELECT response_id AS id FROM ordinary_replies');
  if (targets.length) {
    // Правка после создания архива не должна возвращать старый текст в поиск и пересказы.
    const same = newer.prepare(`SELECT 1 FROM personal_visible_messages
     WHERE id=@id AND chat_id=@chat AND platform_message_id=@receipt AND role='assistant' AND text=@text`);
    staged.exec('CREATE TEMP TABLE revoked_edits(id INTEGER PRIMARY KEY)');
    const revoked: number[] = [];
    const stored =
      staged.prepare(`SELECT m.id,m.chat_id AS chat,m.platform_message_id AS receipt,m.text FROM messages m
    WHERE m.id IN (${targets.join(' UNION ')}) AND m.role='assistant'`);
    for (const row of stored.iterate() as Iterable<{ id: number }>)
      if (!same.get(row)) revoked.push(row.id);
    staged
      .prepare('INSERT INTO revoked_edits SELECT value FROM json_each(?)')
      .run(JSON.stringify(revoked));
    staged.exec(`INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome)
      SELECT m.id,m.chat_id,c.generation,'mismatch' FROM messages m JOIN revoked_edits r USING(id)
      JOIN chat_connections c USING(chat_id) WHERE 1
      ON CONFLICT(message_id) DO UPDATE SET outcome='mismatch',edited_text=NULL WHERE outcome<>'deleted';
      DROP TABLE revoked_edits`);
  }
  // У архива нет доказательства действующих разрешений и отсутствия более новой отправки.
  if (exists('chat_polls'))
    staged.exec(
      "DELETE FROM chat_polls WHERE state<>'closed' OR pending IS NOT NULL OR displayed<>revision",
    );
  if (exists('pin_requests')) staged.exec('DELETE FROM pin_requests');
  if (exists('reply_actions')) staged.exec('DELETE FROM reply_actions');
  if (exists('ordinary_replies')) staged.exec('DELETE FROM ordinary_replies');
  if (exists('reply_cards'))
    staged.exec(
      'DELETE FROM shown_selections WHERE answer_id IN (SELECT answer_id FROM reply_cards); DELETE FROM reply_cards;',
    );
}
