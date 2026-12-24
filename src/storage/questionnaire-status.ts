import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';

export type QuestionnaireStatus = 'filled' | 'empty' | 'unknown';

// Список и ответы бота используют один срез состава. Для подсчёта не читаем тексты анкет.
export function questionnaireStatuses(
  db: Database,
  scope: Pick<ConnectionScope, 'chatId' | 'generation'>,
  now: number,
  user?: UserId,
) {
  const rows = db
    .prepare(
      `
    WITH confirmed(user_id) AS (
      SELECT user_id FROM questionnaire_progress
      WHERE chat_id=@chatId AND generation=@generation AND state='completed' ${user ? 'AND user_id=@user' : ''}
      UNION
      SELECT f.user_id FROM profile_facts f JOIN submitted_questionnaire_fields b ON b.fact_id=f.id
      WHERE f.chat_id=@chatId AND f.generation=@generation AND f.change_kind='set' ${user ? 'AND f.user_id=@user' : ''} AND f.source_kind='self'
      AND f.id>coalesce((SELECT fact_floor FROM connection_source_boundaries WHERE chat_id=@chatId),0)
    )
    SELECT p.user_id AS userId, CASE
      WHEN p.status<>'present' OR c.enabled=0 OR d.needs_verification=1
        OR (d.user_id IS NOT NULL AND d.returned_at IS NULL)
        OR EXISTS(SELECT 1 FROM personal_profile_choices a WHERE a.chat_id=@chatId AND a.generation=@generation AND a.user_id=p.user_id)
        OR EXISTS(SELECT 1 FROM personal_deletions a WHERE a.chat_id=@chatId AND a.generation=@generation AND a.user_id=p.user_id AND confirmed_at IS NOT NULL)
      THEN 'unknown' WHEN b.user_id IS NOT NULL THEN 'filled' ELSE 'empty' END AS status
    FROM chat_participants p JOIN chats c USING(chat_id)
    LEFT JOIN participant_departures d ON d.chat_id=p.chat_id AND d.generation=@generation AND d.user_id=p.user_id
    LEFT JOIN confirmed b ON b.user_id=p.user_id
    WHERE p.chat_id=@chatId ${user ? 'AND p.user_id=@user' : ''} AND p.status IN ('present','unknown')`,
    )
    .all({ chatId: scope.chatId, generation: scope.generation, now, user: user ?? null }) as {
    userId: UserId;
    status: QuestionnaireStatus;
  }[];
  return new Map(rows.map(({ userId, status }) => [userId, status]));
}
