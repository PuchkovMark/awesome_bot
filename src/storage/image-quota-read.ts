import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/lifecycle';
import { imageBudgetWindowMs as day } from '../contracts/image-generation';

export interface ImageUsage {
  readonly user_id: string;
  readonly ends_at: number;
}
export function imageUsage(
  db: Database,
  scope: Pick<ConnectionScope, 'chatId' | 'generation'>,
  now: number,
) {
  return db
    .prepare(
      `SELECT a.user_id,
          CASE WHEN attempted_at IS NOT NULL THEN attempted_at+@day ELSE r.expires_at END AS ends_at
          FROM image_generation_attempts a LEFT JOIN image_generation_requests r ON r.job_id=a.job_id
          WHERE a.chat_id=@chat AND a.generation=@generation AND coalesce(attempted_at,held_at)>@now-@day
          AND (attempted_at>@now-@day OR (a.state='reserved' AND r.expires_at>@now))
          ORDER BY ends_at`,
    )
    .all({ day, now, chat: scope.chatId, generation: scope.generation }) as ImageUsage[];
}
