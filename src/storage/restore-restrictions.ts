import type { Database } from 'better-sqlite3';
export function restoreRestrictions(staged: Database, newer: Database, now: number) {
  const has = (db: Database, name: string) =>
    !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
  if (has(staged, 'cabinet_control_requests')) {
    staged.exec(
      "UPDATE cabinet_control_requests SET outcome=CASE WHEN outcome='working' THEN 'unknown' ELSE 'conflict' END,ticket=NULL WHERE outcome IN ('working','prepared'); UPDATE cabinet_control_versions SET revision=revision+1",
    );
  }
  if (!has(staged, 'chat_restrictions')) return;
  staged.exec('DELETE FROM chat_restrictions; DELETE FROM moderation_confirmations');
  if (!has(newer, 'chat_restrictions')) return;
  const copy =
    staged.prepare(`INSERT INTO chat_restrictions(revision,chat_id,generation,user_id,kind,started_at,expires_at,last_warning,joined_at,outcome)
 SELECT @revision,@chat_id,@generation,@user_id,@kind,@started_at,@expires_at,@last_warning,@joined_at,CASE WHEN @outcome='pending' THEN 'unknown' ELSE @outcome END
 WHERE EXISTS(SELECT 1 FROM chat_connections WHERE chat_id=@chat_id AND generation=@generation)`);
  const attempts = newer.prepare('SELECT stamp FROM restriction_attempts WHERE revision=?').pluck();
  const replay = staged.prepare('INSERT INTO restriction_attempts VALUES(?,?)');
  for (const row of newer
    .prepare(
      'SELECT * FROM chat_restrictions WHERE started_at<=? AND (expires_at IS NULL OR expires_at>?)',
    )
    .iterate(now, now) as Iterable<{ revision: string }>) {
    if (copy.run(row).changes)
      for (const stamp of attempts.iterate(row.revision)) replay.run(row.revision, stamp);
  }
}
