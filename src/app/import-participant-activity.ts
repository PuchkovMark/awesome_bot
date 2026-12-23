import type { Database } from 'better-sqlite3';
import type { ChatId } from '../contracts/identifiers';
import type { VkApi } from '../channels/vk/api';
import { verifyActivityBatch, type KnownActivityMessage } from '../channels/vk/activity-history';
import { historyBounds } from '../storage/history-retention-store';
import { historicalParticipants } from '../storage/participant-history';

export async function importParticipantActivity(
  db: Database,
  api: Pick<VkApi, 'request'>,
  chatId: ChatId,
  now = Date.now(),
) {
  const active =
    db.prepare(`SELECT c.generation,c.revision AS connectionRevision,b.revision,b.message_floor AS floor,a.journal_cleared_at AS clearedAt
    FROM chat_connections c JOIN chats s USING(chat_id) JOIN participant_activity_collection a USING(chat_id,generation)
    LEFT JOIN connection_source_boundaries b USING(chat_id,generation) WHERE c.chat_id=? AND c.state='active' AND s.enabled=1`);
  const scope = active.get(chatId) as
    | {
        generation: number;
        connectionRevision: number;
        revision: number | null;
        floor: number | null;
        clearedAt: number | null;
      }
    | undefined;
  if (!scope) throw Error('Для этой беседы нет активного сбора.');
  const { generation, revision } = scope;
  const current = () => {
    const next = active.get(chatId) as typeof scope | undefined;
    return (
      next?.generation === generation &&
      next.revision === revision &&
      next.connectionRevision === scope.connectionRevision &&
      next.floor === scope.floor &&
      next.clearedAt === scope.clearedAt
    );
  };
  const query = db.prepare(
    `SELECT m.id,m.platform_message_id AS cmid,m.user_id AS user,m.timestamp AS at ${historicalParticipants} ORDER BY m.id`,
  );
  const candidates = () => {
    const { clearedThrough: cleared, expiredThrough: expired } = historyBounds(db, chatId, now);
    return query.all({ chatId, generation, cleared, expired }) as KnownActivityMessage[];
  };
  const before = candidates();
  const { confirmed, excluded } = await verifyActivityBatch(
    api,
    Number(chatId.slice(3)),
    before,
    current,
  );
  return db
    .transaction(() => {
      if (!current()) throw Error('Подключение изменилось во время чтения VK.');
      const live = new Map(candidates().map((row) => [row.id, row]));
      const checked = before
        .filter((p) => {
          const row = live.get(p.id);
          return row?.cmid === p.cmid && row.user === p.user && row.at === p.at;
        })
        .map((row) => row.id);
      const verified = checked.filter((id) => confirmed.has(id));
      const remove = db.prepare('DELETE FROM participant_history_missing WHERE message_id=?');
      const save = db.prepare('INSERT INTO participant_history_missing VALUES(?,?,?,?,?)');
      for (const id of checked) {
        remove.run(id);
        if (!confirmed.has(id))
          save.run(
            id,
            chatId,
            generation,
            revision ?? 0,
            excluded.has(id) ? 'excluded' : 'unavailable',
          );
      }
      const args = { chatId, generation, revision: revision ?? 0, ids: JSON.stringify(verified) };
      const removed = db
        .prepare(
          `DELETE FROM participant_history_receipts WHERE chat_id=@chatId AND generation=@generation
      AND (boundary_revision IS NOT @revision OR message_id NOT IN (SELECT value FROM json_each(@ids)))`,
        )
        .run(args).changes;
      const added = db
        .prepare(
          `INSERT OR IGNORE INTO participant_history_receipts(message_id,chat_id,generation,boundary_revision)
      SELECT value,@chatId,@generation,@revision FROM json_each(@ids)`,
        )
        .run(args).changes;
      return { chatId, checked: before.length, verified: verified.length, added, removed };
    })
    .immediate();
}
