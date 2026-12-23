import type { UserId } from '../contracts/index';
import type { MemberRead, MemberCardData } from '../contracts/cabinet-participants';
import type { Storage } from '../storage/types';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { memberProfile } from '../storage/member-profile';
import { memberGallery } from '../storage/drawing-archive';
import { memberStatistics } from '../storage/member-statistics';
import { memberReport } from '../storage/cabinet-participants';
import { metricsWindow } from '../core/chat-request-metrics';
import { memberAccess } from './cabinet-member-access';

export function readMemberCard(
  storage: Storage,
  actor: UserId,
  q: Extract<MemberRead, { operation: 'member_card' }>,
  owner: boolean,
  now: number,
): MemberCardData | null {
  if (!memberAccess(storage, actor, q, owner)) return null;
  const lifecycle = lifecycleBackend(storage);
  const scope = lifecycle.current(q.chatId);
  if (scope.generation !== q.generation) return null;
  const window = metricsWindow(q.period, now);
  return lifecycle.transaction(scope, (db) => {
    const report = memberReport(
      storage,
      actor,
      scope,
      q.view === 'local',
      window,
      '',
      { section: 'activity', limit: 10, offset: 0, direction: 'asc', sort: 'messages' },
      now,
      { focus: q.user },
    );
    const activity = report?.members[0];
    if (!report || !activity || activity.user !== q.user) return null;
    const profile = memberProfile(db, scope, actor, q.user, q.view === 'owner', now);
    if (!profile) return null;
    const gallery = memberGallery(
      db,
      scope,
      actor,
      q.user,
      q.view === 'owner',
      window.from,
      window.through,
      now,
      q.offset,
    );
    const stats = memberStatistics(db, scope, q.user, window, now);
    if (!stats || !gallery) return null;
    const { status, picture, pairs, since } = profile;
    return {
      chatId: q.chatId,
      generation: q.generation,
      view: q.view,
      user: q.user,
      period: q.period,
      offset: q.offset,
      from: window.from,
      through: window.through,
      coverage: report.coverage,
      starts: report.starts,
      role: db
        .prepare('SELECT role FROM chat_participants WHERE chat_id=? AND user_id=?')
        .pluck()
        .get(q.chatId, q.user) as MemberCardData['role'],
      activity: {
        ...activity,
        lastMessage: stats.lastMessage,
        messages: stats.timeline.total.count,
      },
      profile: { status, picture, pairs, restricted: since === null },
      stats,
      gallery,
    };
  });
}
