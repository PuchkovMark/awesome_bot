import { createHash } from 'node:crypto';
import { isQuestionnaireMember } from '../storage/questionnaire-input';
import type { UserId } from '../contracts/index';
import type {
  MemberRead,
  MemberUpdate,
  MemberMetrics,
  MemberDrawings,
  MemberPermission,
  MemberCardData,
} from '../contracts/cabinet-participants';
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
  const result = readCard(storage, actor, q, owner, now);
  return result && 'profile' in result ? result : null;
}
export function readCard(
  storage: Storage,
  actor: UserId,
  q: Extract<MemberRead, { operation: 'member_card' }> | MemberUpdate,
  owner: boolean,
  now: number,
): MemberCardData | MemberMetrics | MemberDrawings | MemberPermission | null {
  if (!memberAccess(storage, actor, q, owner)) return null;
  const lifecycle = lifecycleBackend(storage);
  const scope = lifecycle.current(q.chatId);
  if (scope.generation !== q.generation) return null;
  const window = metricsWindow(q.period, now);
  return lifecycle.transaction(scope, (db) => {
    const base = {
      chatId: q.chatId,
      generation: q.generation,
      view: q.view,
      user: q.user,
      period: q.period,
      offset: q.offset,
      from: window.from,
      through: window.through,
    };
    if (
      !isQuestionnaireMember(db, scope, q.user) ||
      (q.view === 'local' && !isQuestionnaireMember(db, scope, actor))
    )
      return null;
    let content: Pick<MemberCardData, 'profile' | 'gallery' | 'profileVersion'> | undefined;
    if (q.operation !== 'member_stats') {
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
        profile,
      );
      if (!gallery) return null;
      if (q.operation === 'member_gallery') return { ...base, gallery };
      const { status, picture, pairs, restricted } = profile;
      const fields = { status, picture, pairs, restricted };
      const profileVersion = createHash('sha256')
        .update(JSON.stringify([actor, q.chatId, q.generation, q.view, q.user, fields]))
        .digest('base64url');
      if (q.operation === 'member_check')
        return { ...base, profileVersion, status, drawings: gallery.items.map((item) => item.id) };
      content = { profile: fields, profileVersion, gallery };
    }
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
    const stats = memberStatistics(db, scope, q.user, window, now);
    if (!stats) return null;
    return {
      ...base,
      ...content,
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
      stats,
    };
  });
}
