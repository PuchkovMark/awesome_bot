import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import { questionnaireFields } from './questionnaire-fields';
import { cabinetAudienceSince } from './chat-disclosure-store';
import { isQuestionnaireMember } from './questionnaire-input';
import { profileAdmitted } from './personal-data-store';
import { questionnaireStatuses } from './questionnaire-status';

export function memberProfile(
  db: Database,
  scope: ConnectionScope,
  actor: UserId,
  user: UserId,
  owner: boolean,
  now: number,
) {
  if (!isQuestionnaireMember(db, scope, user)) return null;
  const present = isQuestionnaireMember(db, scope, actor);
  if (!present && !owner) return null;
  const since = present ? 0 : cabinetAudienceSince(db, scope);
  const status = questionnaireStatuses(db, scope, now).get(user) ?? 'unknown';
  if (!profileAdmitted(db, scope, user, now) || status === 'unknown')
    return { status: 'unknown' as const, pairs: [], picture: null, since: null };
  if (since === null || status === 'empty') return { status, pairs: [], picture: null, since };
  const { picture, pairs } = questionnaireFields(db, scope, user, now, since);
  return { status, pairs, picture, since };
}
