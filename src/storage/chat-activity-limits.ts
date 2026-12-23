import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import { imageChatLimit, imageAuthorLimit } from '../contracts/image-generation';
import { documentChatLimit, documentAuthorLimit } from '../contracts/message-document';
import { researchReserve, toolBatch, reminderLimit } from '../contracts/tool-activity';
import { imageUsage } from './image-generation-store';
import { documentUsage, exemptFromDocumentQuota } from './document-quota-store';
import { researchUsage } from './search-research-store';
import { readBudget } from './token-budget-read';

function allowance(ends: number[], limit: number) {
  const next = ends.at(0);
  return {
    limit,
    used: ends.length,
    remaining: Math.max(0, limit - ends.length),
    ...(next !== undefined && { nextRelease: new Date(next).toISOString() }),
  };
}
function rolling(
  usage: readonly { author: string; ends: number }[],
  user: UserId,
  group: boolean,
  authorLimit: number,
  chatLimit: number,
) {
  const mine = usage.filter((row) => row.author === user).map((row) => row.ends);
  const author = allowance(mine, authorLimit);
  const room = usage.map((row) => row.ends);
  const chat = group ? allowance(room, chatLimit) : undefined;
  const retryAt = Math.max(
    mine[mine.length - authorLimit] ?? 0,
    group ? (room[room.length - chatLimit] ?? 0) : 0,
  );
  return {
    author,
    ...(chat && { chat }),
    available: Math.min(author.remaining, chat?.remaining ?? Infinity),
    ...(retryAt && { oneAvailableAt: new Date(retryAt).toISOString() }),
  };
}

export function activityLimits(
  db: Database,
  scope: ConnectionScope,
  user: UserId,
  group: boolean,
  now: number,
  researchChatLimit?: number,
) {
  const images = imageUsage(db, scope, now).map((r) => ({ author: r.user_id, ends: r.ends_at }));
  const documents = exemptFromDocumentQuota(db, scope)
    ? { dailyQuota: false }
    : rolling(documentUsage(db, scope, now), user, group, documentAuthorLimit, documentChatLimit);
  const { confirmed, reserved, remaining, limit } = readBudget(db, scope, group, now).total;
  const quota =
    researchChatLimit !== undefined ? researchUsage(db, scope.generation, now).chat : undefined;
  return {
    at: new Date(now).toISOString(),
    window: 'скользящие 24 часа, с резервами',
    images: rolling(images, user, group, imageAuthorLimit, imageChatLimit),
    documents,
    search: {
      dailyRequestLimit: null,
      providerBalance: 'unknown',
      note: 'Нет отдельного суточного числа обычных поисков. Действуют общий бюджет и условия поставщика.',
    },
    research:
      quota !== undefined && researchChatLimit !== undefined
        ? {
            unit: 'credits',
            reset: '00:00 UTC, незакрытые резервы остаются',
            reserve: researchReserve,
            chatLimit: researchChatLimit,
            used: quota,
            remaining: Math.max(0, researchChatLimit - quota),
          }
        : { available: false },
    tokens: {
      limit: String(limit),
      confirmed: String(confirmed),
      reserved: String(reserved),
      remaining: String(remaining),
    },
    batch: toolBatch,
    activeRemindersPerAuthor: reminderLimit,
    reminderBalance: 'Не раскрывается между чатами.',
  };
}
