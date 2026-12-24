import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import type {
  FactReliability,
  FactSourceKind,
  FactVisibility,
  OwnProfileFact,
} from './participant-types';
import { birthdayField } from '../core/birthdays/sources';
import { historyBounds } from './history-retention-store';
import { profileAdmitted } from './personal-data-store';
import { questionnaireFieldPrefix } from './questionnaire-types';
import { requireInput } from './validation';

function normalizedInterest(value: string): string {
  return value.normalize('NFC').trim().toLowerCase().replace(/\s+/gu, ' ');
}

export function interestKey(interest: string): string {
  requireInput(typeof interest === 'string');
  const result = normalizedInterest(interest);
  requireInput(Boolean(result) && !result.includes('\0'));
  return result;
}

export type ProfileQuery =
  | { readonly kind: 'profile'; readonly subjectId: UserId }
  | { readonly kind: 'interest'; readonly interest: string };

interface FactRow {
  readonly id: number;
  readonly messageRowId: number | null;
  readonly sourceMessageId: string | null;
  readonly sourceAt: number | null;
  readonly eventKey: string | null;
  readonly userId: UserId;
  readonly fieldKey: string;
  readonly interest: string;
  readonly value: string;
  readonly kind: 'set' | 'visibility' | 'withdraw';
  readonly sourceKind: FactSourceKind;
  readonly visibility: FactVisibility;
  readonly reliability: FactReliability;
  readonly legacy: number;
  readonly rejected: number;
  readonly question: string | null;
  readonly birthdayHidden?: number;
  readonly questionPosition: number | null;
  readonly questionnaireAttempt: string | null;
  readonly publicQuestionnaireAttempt: string | null;
  readonly authorPresent: number;
}
export const inferenceFreshnessMs = 90 * 86_400_000;
export const sourcePriority = { self: 3, admin: 2, inferred: 1 } as const;

interface Slot {
  fact?: FactRow;
  restriction?: FactRow;
  legacyRestriction?: FactVisibility;
}

type Selection = ProfileQuery | { readonly kind: 'roster' };
function selectSlots(db: Database, scope: ConnectionScope, query: Selection, now: number) {
  if (!db.prepare('SELECT 1 FROM chats WHERE chat_id=? AND enabled=1').get(scope.chatId))
    return new Map<UserId, Map<string, Slot>>();

  const bounds = historyBounds(db, scope.chatId, now);
  const profile = query.kind === 'profile';
  const condition =
    query.kind === 'roster'
      ? `
    NOT EXISTS (SELECT 1 FROM personal_profile_choices c WHERE c.chat_id=@chat AND c.generation=@generation AND c.user_id=f.user_id)
    AND NOT EXISTS (SELECT 1 FROM personal_deletions d WHERE d.chat_id=@chat AND d.generation=@generation AND d.user_id=f.user_id AND d.confirmed_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM participant_departures l WHERE l.chat_id=@chat AND l.generation=@generation AND l.user_id=f.user_id AND (l.returned_at IS NULL OR l.needs_verification=1))
    AND EXISTS (SELECT 1 FROM chat_connections a WHERE a.chat_id=@chat AND a.generation=@generation AND a.state='active')
  `
      : profile
        ? 'f.user_id=@subject'
        : "f.field_key='interest' AND (f.interest_key=@subject OR f.generation IS NULL)";
  const rows = db
    .prepare(
      `SELECT f.id, f.user_id AS userId, f.field_key AS fieldKey, f.interest_key AS interest,
      f.change_kind AS kind, f.source_kind AS sourceKind, f.value, f.visibility, f.reliability,
      f.source_message_id AS sourceMessageId,f.source_at AS sourceAt,f.event_key AS eventKey,
      f.generation IS NULL AS legacy, r.fact_id IS NOT NULL AS rejected,
      q.question, q.position AS questionPosition, q.attempt AS questionnaireAttempt,
      f.questionnaire_public_attempt AS publicQuestionnaireAttempt,
      (p.status='present') AS authorPresent,b.hidden AS birthdayHidden,
      CASE WHEN f.source_kind<>'self' OR q.fact_id IS NOT NULL THEN (SELECT m.id FROM context_visible_messages m
        WHERE m.chat_id=f.chat_id AND m.platform_message_id=f.source_message_id
        AND m.id>@clearedThrough AND m.timestamp>@expiredThrough) END AS messageRowId
    FROM profile_facts f JOIN chat_participants p USING(chat_id,user_id)
    LEFT JOIN birthday_choices b ON (b.chat_id,b.generation,b.user_id)=(f.chat_id,@generation,f.user_id)
    LEFT JOIN profile_fact_rejections r ON r.fact_id=f.id
    LEFT JOIN questionnaire_answer_facts q
      ON (q.chat_id,q.generation,q.user_id,q.field_key)=(f.chat_id,f.generation,f.user_id,f.field_key)
    WHERE f.chat_id=@chat AND (f.generation=@generation OR (f.generation IS NULL AND f.visibility<>'chat'))
      AND (f.change_kind<>'set' OR f.id>coalesce((SELECT fact_floor FROM connection_source_boundaries WHERE chat_id=@chat),0))
      AND ${profile ? "p.status IN ('present','unknown')" : "p.status='present'"} AND ${condition}
      AND (f.field_key NOT GLOB '${questionnaireFieldPrefix}*' OR (q.fact_id IS NOT NULL AND f.source_kind='self'))
      AND (f.source_kind='self' OR f.generation IS NULL OR EXISTS (
        SELECT 1 FROM context_visible_messages m
        WHERE m.chat_id=f.chat_id AND m.platform_message_id=f.source_message_id
          AND m.id>@clearedThrough AND m.timestamp>@expiredThrough
      ))
    ORDER BY f.source_at DESC, f.event_key COLLATE BINARY DESC, (f.change_kind='withdraw') DESC, f.id`,
    )
    .all({
      chat: scope.chatId,
      generation: scope.generation,
      ...(query.kind !== 'roster' && {
        subject: query.kind === 'profile' ? query.subjectId : query.interest,
      }),
      ...bounds,
    }) as FactRow[];

  const byUser = new Map<UserId, Map<string, Slot>>();
  for (const row of rows) {
    const interest =
      row.legacy && row.fieldKey === 'interest' ? normalizedInterest(row.value) : row.interest;
    if (query.kind === 'interest' && interest !== query.interest) continue;
    const key = row.fieldKey + '\0' + interest;
    let slots = byUser.get(row.userId);
    if (!slots) {
      slots = new Map<string, Slot>();
      byUser.set(row.userId, slots);
    }
    let slot = slots.get(key);
    if (!slot) {
      slot = {};
      slots.set(key, slot);
    }
    if (row.legacy) {
      // Старые строки не подтверждают допуск, но сохраняют уже известное ограничение.
      if (slot.legacyRestriction === undefined || row.visibility === 'unknown')
        slot.legacyRestriction = row.visibility;
    } else if (row.kind === 'visibility') {
      slot.restriction ??= row;
    } else if (
      !slot.fact ||
      sourcePriority[row.sourceKind] > sourcePriority[slot.fact.sourceKind]
    ) {
      slot.fact = row;
    }
  }

  return byUser;
}

function slotVisibility(slot: Slot): FactVisibility {
  const { fact, restriction } = slot;
  const visibility =
    restriction?.visibility ?? slot.legacyRestriction ?? fact?.visibility ?? 'chat';
  if (!fact?.questionnaireAttempt) return visibility;
  if (
    fact.publicQuestionnaireAttempt === fact.questionnaireAttempt &&
    fact.visibility === 'chat' &&
    (visibility === 'chat' ||
      (restriction &&
        fact.sourceAt !== null &&
        restriction.sourceAt !== null &&
        fact.sourceAt > restriction.sourceAt))
  )
    return 'chat';
  return visibility === 'chat' ? 'unknown' : visibility;
}

export function selectCurrentFacts(
  db: Database,
  scope: ConnectionScope,
  query: Selection,
  now: number,
) {
  const byUser = selectSlots(db, scope, query, now);
  const selected: {
    row: FactRow;
    restrictionId: number | null;
    visibility: FactVisibility;
    stale: boolean;
  }[] = [];
  for (const [user, slots] of byUser) {
    if (query.kind !== 'roster' && !profileAdmitted(db, scope, user, now)) continue;
    for (const slot of slots.values()) {
      const { fact, restriction } = slot;
      if (fact?.kind === 'set' && !fact.rejected)
        selected.push({
          row: fact,
          restrictionId: restriction?.id ?? null,
          visibility:
            fact.birthdayHidden && birthdayField(fact.question ?? fact.fieldKey)
              ? 'unknown'
              : slotVisibility(slot),
          stale:
            fact.sourceKind === 'inferred' &&
            fact.sourceAt !== null &&
            now - fact.sourceAt >= inferenceFreshnessMs,
        });
    }
  }
  // Сортировка по строкам фактов сохраняет порядок не изменившихся позиций.
  return selected.sort((left, right) => left.row.id - right.row.id);
}

export function selectPublicFacts(
  db: Database,
  scope: ConnectionScope,
  query: ProfileQuery,
  now: number,
) {
  return selectCurrentFacts(db, scope, query, now).filter(
    (fact) =>
      publiclyVisibleFact(fact) && (query.kind === 'profile' || fact.row.sourceKind === 'self'),
  );
}

export function publiclyVisibleFact({
  row,
  visibility,
}: ReturnType<typeof selectCurrentFacts>[number]) {
  return visibility === 'chat' && (row.questionnaireAttempt === null || row.authorPresent === 1);
}

export function selectOwnProfile(
  db: Database,
  scope: ConnectionScope,
  actor: UserId,
  now: number,
): readonly OwnProfileFact[] {
  return selectCurrentFacts(db, scope, { kind: 'profile', subjectId: actor }, now).map(
    ({
      row: { id, fieldKey, value, sourceKind, reliability, interest, sourceAt, question },
      stale,
      restrictionId,
      visibility,
    }) => ({
      fieldKey,
      value,
      sourceKind,
      reliability,
      ...(sourceKind === 'inferred' && sourceAt !== null ? { evidenceAt: sourceAt } : {}),
      ...(stale ? { stale: true as const } : {}),
      ...(question !== null ? { question } : {}),
      interest,
      factId: id,
      restrictionId,
      visibility,
    }),
  );
}

export function ownInterestRestriction(
  db: Database,
  scope: ConnectionScope,
  actor: UserId,
  interest: string,
  now: number,
): FactVisibility {
  const slot = selectSlots(db, scope, { kind: 'profile', subjectId: actor }, now)
    .get(actor)
    ?.get('interest' + '\0' + interest);
  return slot ? slotVisibility(slot) : 'chat';
}
