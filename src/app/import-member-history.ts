import type { Database } from 'better-sqlite3';
import {
  readVkMembershipHistory,
  type HistoricalMovement,
} from '../channels/vk/membership-history';
import { createVkSdkApi, type VkApi } from '../channels/vk/api';
import { metricsRetention } from '../storage/metrics-retention';
import type { ChatId } from '../contracts/identifiers';
import { importParticipantActivity } from './import-participant-activity';

// Поколения выдаются по порядку. Если один из меньших номеров выбыл, старое подключение этой
// беседы исключить нельзя, поэтому в таком случае границей служит начало текущего подключения.
const scopes = `SELECT c.chat_id AS chatId,c.generation,c.revision,
 max(s.created_at,m.started_at) AS floor,
 CASE WHEN (SELECT count(*) FROM chat_connections previous WHERE previous.generation<c.generation)=c.generation-1
 THEN 0 ELSE max(s.created_at,m.started_at) END AS generationFloor,coalesce(a.journal_cleared_at+1,0) AS cleared,a.started_at AS observed
 FROM chat_connections c JOIN chats s USING(chat_id) JOIN chat_metrics_collection m USING(chat_id,generation)
 JOIN participant_activity_collection a USING(chat_id,generation)
 WHERE c.state='active' AND s.enabled=1 AND c.chat_id=@chatId`;

interface HistoryScope {
  chatId: ChatId;
  generation: number;
  revision: number;
  floor: number;
  generationFloor: number;
  cleared: number;
  observed: number;
}

export async function importMemberHistory(
  db: Database,
  api: Pick<VkApi, 'request'>,
  chatId: ChatId,
  now = Date.now(),
) {
  const scope = db.prepare(scopes).get({ chatId }) as HistoryScope | undefined;
  if (!scope) throw Error('Для этой беседы нет активного сбора.');
  const prefix = 'message:';
  const known = (
    db
      .prepare('SELECT event_key FROM participant_events WHERE chat_id=? AND generation=?')
      .pluck()
      .all(chatId, scope.generation) as string[]
  )
    .filter((k) => /^message:[1-9][0-9]*$/.test(k))
    .map((k) => Number(k.slice(prefix.length)))
    .filter(Number.isSafeInteger);
  const from = Math.max(scope.generationFloor, scope.cleared, metricsRetention(now).day);
  const result = await readVkMembershipHistory(
    api,
    Number(chatId.slice(3)),
    known,
    from,
    Math.min(now, scope.observed - 1),
    Math.max(scope.floor, from),
  );
  return db
    .transaction(() => {
      const active = db.prepare(scopes).get({ chatId }) as HistoryScope | undefined;
      if (
        !active ||
        active.revision !== scope.revision ||
        active.generation !== scope.generation ||
        active.floor !== scope.floor ||
        active.generationFloor !== scope.generationFloor ||
        active.cleared !== scope.cleared ||
        active.observed !== scope.observed
      )
        throw Error('Подключение изменилось во время чтения VK.');
      const insert =
        db.prepare(`INSERT INTO participant_movements(chat_id,generation,user_id,change,earliest,latest,exact)
      SELECT @chatId,@generation,@user,@change,@at,@at,1
      WHERE NOT EXISTS(SELECT 1 FROM personal_deletions WHERE chat_id=@chatId AND generation=@generation AND user_id=@user AND confirmed_at IS NOT NULL)
      AND NOT EXISTS(SELECT 1 FROM participant_departures WHERE chat_id=@chatId AND generation=@generation AND user_id=@user AND purged_at>=@at)
      AND (SELECT count(*) FROM participant_movements WHERE chat_id=@chatId AND generation=@generation AND user_id=@user AND change=@change AND latest=@at AND exact=1)<@ordinal`);
      const added: Record<HistoricalMovement['change'], number> = {
        joined: 0,
        left: 0,
        removed: 0,
      };
      for (const { user, at, change, occurrences } of result.movements) {
        for (let ordinal = 1; ordinal <= occurrences; ordinal++)
          added[change] += insert.run({
            chatId,
            generation: scope.generation,
            user,
            at,
            change,
            ordinal,
          }).changes;
      }
      return {
        chatId,
        historyAvailable: result.historyAvailable,
        from,
        through: scope.observed - 1,
        added,
      };
    })
    .immediate();
}

export async function importVkHistory(
  path: string,
  vk: { token: string; groupId: number },
  chat: ChatId,
  signal?: AbortSignal,
  operation: 'movements' | 'activity' = 'movements',
) {
  const { default: Driver } = await import('better-sqlite3');
  const db = new Driver(path, { fileMustExist: true });
  try {
    db.pragma('foreign_keys=ON');
    const read = operation === 'activity' ? importParticipantActivity : importMemberHistory;
    return await read(db, createVkSdkApi(vk.groupId, vk.token, signal), chat);
  } finally {
    db.close();
  }
}
