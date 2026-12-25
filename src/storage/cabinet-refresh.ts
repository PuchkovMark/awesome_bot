import { runningHolds, tokenBudgetWindowMs } from './token-budget-read';
import { imageUsage } from './image-quota-read';
import { imageBudgetWindowMs } from '../contracts/image-generation';
import { createHash } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { CabinetWatch, CabinetLiveSnapshot } from '../contracts/cabinet-live';
import type { RefreshTopic } from '../contracts/cabinet-refresh';
import type { ChatId } from '../contracts/identifiers';

type Version = {
  chatId: ChatId;
  generation: number;
  role: string | null;
  state: string;
  pause_reason: string | null;
  enabled: number | null;
  journal: number;
  roster: number;
  usage: number;
  media: number;
  reports: number;
  diagnostics: number;
  budget: number;
};
const stamp = (...args: unknown[]) =>
  createHash('sha256').update(JSON.stringify(args)).digest('base64url');

export function refreshSnapshot(
  db: Database,
  topic: RefreshTopic,
  visible: Version[],
  group: (id: ChatId) => boolean,
  now: number,
  view: CabinetWatch['view'],
  personal?: import('../contracts/cabinet-bot').CabinetTarget,
): CabinetLiveSnapshot | null {
  const hour = Math.floor(now / 3600000),
    day = Math.floor(hour / 24);
  const changes: CabinetLiveSnapshot['changes'] = {
    settings: stamp(
      visible.map((r) => [r.chatId, r.generation, r.role, r.state, r.pause_reason, r.enabled]),
      ...(personal ? [personal] : []),
    ),
  };
  if (topic === 'list') {
    changes.list = stamp(
      day,
      changes.settings,
      visible.map((r) => [group(r.chatId) ? r.journal : 0, view === 'owner' ? r.media : 0]),
    );
  } else if (topic !== 'mine') {
    const overview = topic === 'overview' || topic === 'overview_reports';
    const r = visible[0];
    if (!r) return null;
    if (
      !group(r.chatId) &&
      [
        'conversation',
        'members',
        'overview',
        'overview_reports',
        'polls',
        'memory',
        'access',
      ].includes(topic)
    )
      return null;
    if (topic === 'conversation' || overview) changes.messages = stamp(hour, r.journal);
    if (topic === 'conversation') changes.movements = stamp(hour, r.roster);
    if (overview || topic === 'members')
      changes.participants = stamp(day, r.journal, r.roster, r.usage);
    if (topic === 'members') changes.profile = stamp(r.roster);
    if (topic === 'tokens' || topic === 'activity' || topic === 'overview_reports')
      changes.reports = stamp(hour, r.reports, r.media);
    if (topic === 'diagnostics') changes.diagnostics = stamp(hour, r.diagnostics);
    if (topic === 'budget')
      changes.budget = stamp(
        day,
        r.budget,
        db
          .prepare(
            'SELECT min(admitted_at) FROM token_budget_attempts WHERE chat_id=? AND generation=? AND admitted_at>? AND admitted_at<=?',
          )
          .pluck()
          .get(r.chatId, r.generation, now - tokenBudgetWindowMs, now),
        [...runningHolds(db, r)],
        imageUsage(db, r, now).length,
        db
          .prepare(
            'SELECT at FROM chat_image_limit_notices WHERE chat_id=? AND generation=? AND at>? AND at<=?',
          )
          .pluck()
          .get(r.chatId, r.generation, now - imageBudgetWindowMs, now),
      );
    if (topic === 'polls')
      changes.polls = stamp(
        db
          .prepare(
            "SELECT question_id,revision,state FROM chat_polls WHERE chat_id=? AND generation=? AND state='open' ORDER BY question_id",
          )
          .all(r.chatId, r.generation),
      );
    if (topic === 'memory')
      changes.memory = stamp(
        r.journal,
        db.prepare('SELECT max(id) FROM messages WHERE chat_id=?').pluck().get(r.chatId),
      );
  }
  return { topic, changes, cursor: stamp(view, topic, changes) };
}
