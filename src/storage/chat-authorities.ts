import type { Database } from 'better-sqlite3';
import type { ChatId } from '../contracts/index';
import { timestamp } from './validation';

export function installAuthorities(db: Database, chatId: ChatId, grantedAt = Date.now()) {
  timestamp(grantedAt);
  for (const [basis, column] of [
    ['creator', 'creator_id'],
    ['inviter', 'inviter_id'],
  ] as const) {
    db.prepare(
      `INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at,granted_by)
      SELECT c.chat_id,c.${column},?,?,NULL FROM chat_connections c JOIN chats s USING(chat_id)
      WHERE c.chat_id=? AND c.state='active' AND c.${basis}_applied=0 AND c.${column} IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM active_admin_denials r WHERE r.chat_id=c.chat_id AND r.user_id=c.${column})
      ON CONFLICT DO NOTHING`,
    ).run(basis, grantedAt, chatId);
    db.prepare(
      `UPDATE chat_connections SET ${basis}_applied=1 WHERE chat_id=? AND state='active' AND EXISTS(SELECT 1 FROM chats WHERE chat_id=?)`,
    ).run(chatId, chatId);
  }
}
