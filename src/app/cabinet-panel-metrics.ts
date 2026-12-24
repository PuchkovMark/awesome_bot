import { createHash } from 'node:crypto';
import type { UserId } from '../contracts/identifiers';
import type { PanelQuery, PanelMetrics } from '../contracts/cabinet-refresh';
import type { CabinetResult } from '../contracts/cabinet-bot';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { readPoll } from '../storage/chat-polls';
import { memberAccess } from './cabinet-member-access';
import { historySnapshot } from './cabinet-memory';
import type { cabinetOperations } from './cabinet-bot';

export function panelMetrics(
  options: Parameters<typeof cabinetOperations>[0],
  actor: UserId,
  q: PanelQuery,
  binding: string | undefined,
): CabinetResult {
  const owner =
    actor === options.ownerId &&
    !!binding &&
    options.authorization.checkInstallationOwner(actor, 'service.chats.read').allowed;
  if (!options.group(q.chatId) || !memberAccess(options.storage, actor, q, owner))
    return { ok: false, error: 'forbidden' };
  const life = lifecycleBackend(options.storage);
  const scope = life.current(q.chatId);
  if (scope.generation !== q.generation) return { ok: false, error: 'stale_request' };
  return life.transaction(scope, (db) => {
    const now = (options.clock ?? Date.now)();
    const votes: PanelMetrics['votes'] = [];
    if (q.polls === null)
      return {
        ok: true as const,
        value: { history: historySnapshot({ db, scope, now }).count, votes },
      };
    for (const item of q.polls) {
      const poll = readPoll(db, scope, item.id);
      if (!poll || !['open', 'closed'].includes(poll.state)) continue;
      const signature = createHash('sha256')
        .update(JSON.stringify([poll.title, poll.options]))
        .digest('hex');
      if (signature !== item.signature) continue;
      votes.push({ id: item.id, counts: [...poll.counts], closed: poll.state === 'closed' });
    }
    return { ok: true as const, value: { history: null, votes } };
  });
}
