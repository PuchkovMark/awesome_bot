import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts/index';
import type { QuestionnaireRevision } from '../contracts/questionnaire';
import { legacyQuestionnaire } from '../core/questionnaires/legacy-template';
import { inferenceField } from './profile-inference-evidence';
import { publiclyVisibleFact, selectCurrentFacts } from './profile-fact-selection';

// В готовой анкете остаётся нормализованный ключ. Восстанавливаем только подпись для показа.
const labels = new Map<string, string>([
  ...legacyQuestionnaire.questions.map(({ text }) => [inferenceField(text), text] as const),
  ['city', 'Город'],
  ['interest', 'Интересы'],
  ['occupation', 'Занятие'],
  ['name', 'Имя'],
  ['pet', 'Питомец'],
]);

export function submittedQuestionnaireIds(db: Database, scope: ConnectionScope, user: UserId) {
  return db
    .prepare(
      `SELECT f.id FROM submitted_questionnaire_fields b JOIN profile_facts f ON f.id=b.fact_id
    WHERE f.chat_id=? AND f.generation=? AND f.user_id=? AND f.source_kind='self' AND f.change_kind='set'
    AND f.id>coalesce((SELECT fact_floor FROM connection_source_boundaries WHERE chat_id=?),0)
    ORDER BY f.id`,
    )
    .pluck()
    .all(scope.chatId, scope.generation, user, scope.chatId) as number[];
}

// Допуск читателя проверяет вызывающий канал. Не подменяем скрытое поле предыдущей версией.
export function questionnaireFields(
  db: Database,
  scope: ConnectionScope,
  user: UserId,
  now: number,
  since: number,
  outside = false,
) {
  const submitted = submittedQuestionnaireIds(db, scope, user);
  const hidden = outside
    ? db.prepare('SELECT 1 FROM legacy_member_fields WHERE fact_id=?')
    : undefined;
  let limited = false;
  const saved = new Set(submitted);
  const completed = db
    .prepare(
      "SELECT attempt,template FROM questionnaire_progress WHERE chat_id=? AND generation=? AND user_id=? AND state='completed'",
    )
    .get(scope.chatId, scope.generation, user) as { attempt: string; template: string } | undefined;
  const attempt = completed?.attempt;
  let pictureRow = db
    .prepare(
      `SELECT revision,attempt,submitted_fact FROM questionnaire_pictures
   WHERE chat_id=? AND generation=? AND user_id=? AND image IS NOT NULL AND changed_at>?`,
    )
    .get(scope.chatId, scope.generation, user, since) as
    { revision: string; attempt: string | null; submitted_fact: number | null } | undefined;
  if (
    outside &&
    pictureRow &&
    db
      .prepare(
        'SELECT 1 FROM legacy_member_pictures WHERE chat_id=? AND generation=? AND user_id=? AND revision=?',
      )
      .get(scope.chatId, scope.generation, user, pictureRow.revision)
  ) {
    limited = true;
    pictureRow = undefined;
  }
  const picture =
    pictureRow &&
    (pictureRow.attempt === attempt ||
      (pictureRow.submitted_fact !== null && saved.has(pictureRow.submitted_fact)))
      ? pictureRow.revision
      : null;
  const filled = !!attempt || saved.size > 0;
  type Field = {
    question: string;
    answer: string | null;
    position: number;
    at: number;
    id: number;
    restriction: number | null;
  };
  const fields = new Map<string, Field>();
  const facts = filled
    ? selectCurrentFacts(db, scope, { kind: 'profile', subjectId: user }, now)
    : [];
  // Порядок задаёт весь закреплённый список, даже если вручную заполнен один пункт.
  // Одинаковые подписи с разными ограничениями нельзя объединять по тексту.
  const positions = new Map<string, number | null>();
  if (completed) {
    const template = JSON.parse(completed.template) as QuestionnaireRevision;
    for (const question of template.questions ?? []) {
      const label = inferenceField(question.text);
      positions.set(label, positions.has(label) ? null : question.position);
    }
  }
  for (const fact of facts) {
    const { row } = fact;
    const standard = row.questionnaireAttempt === attempt && row.question !== null;
    if (!standard && !saved.has(row.id)) continue;
    const label = row.question ?? labels.get(row.fieldKey) ?? row.fieldKey;
    const key = standard ? inferenceField(label) : row.fieldKey;
    const position = positions.get(key);
    const repeated = position === null;
    if (repeated && !standard && key !== 'interest') continue;
    const slot = key === 'interest' ? key + '\0' + row.value : repeated ? row.fieldKey : key;
    const prev = fields.get(slot);
    const at = row.sourceAt ?? 0;
    const blocked = !!hidden?.get(row.id);
    if (blocked) limited = true;
    const newer = !prev || at > prev.at || (at === prev.at && row.id > prev.id);
    const value = newer
      ? {
          at,
          id: row.id,
          restriction: fact.restrictionId,
          answer: !blocked && at > since && publiclyVisibleFact(fact) ? row.value : null,
        }
      : prev;
    fields.set(slot, {
      ...value,
      question: standard ? label : (prev?.question ?? label),
      position: row.questionPosition ?? position ?? prev?.position ?? 10000 + row.id,
    });
  }
  const rows = [...fields.values()].sort((a, b) => a.position - b.position);
  return {
    attempt: attempt ?? null,
    limited,
    submitted,
    filled,
    picture,
    pairs: rows.flatMap(({ question, answer }) => (answer === null ? [] : [{ question, answer }])),
    revisions: rows.map((row) => [row.id, row.restriction, row.answer !== null]),
  };
}
