import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import { questionnaireFields } from './questionnaire-fields';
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
  const outside = !present;
  const status = questionnaireStatuses(db, scope, now, user).get(user) ?? 'unknown';
  if (!profileAdmitted(db, scope, user, now) || status === 'unknown')
    return { status: 'unknown' as const, pairs: [], picture: null, since: null, restricted: false };
  if (status === 'empty') return { status, pairs: [], picture: null, since: 0, restricted: false };
  const { picture, pairs, limited } = questionnaireFields(db, scope, user, now, 0, outside);
  return { status, picture, pairs, since: 0, restricted: limited && !picture && !pairs.length };
}
