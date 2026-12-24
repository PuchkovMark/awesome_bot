import type { ConnectionScope, UserId } from '../contracts/index';
import { publicNames, safeName } from './birthday-calendar';
import { legacyQuestionnaire } from '../core/questionnaires/legacy-template';
import { birthdayField } from '../core/birthdays/sources';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { selectCurrentFacts, publiclyVisibleFact } from '../storage/profile-fact-selection';
import { inferenceField, inferenceValue } from '../storage/profile-inference-evidence';
import type { Storage } from '../storage/types';
import { selectParticipant } from './participant-selection';

export const questionnaireFieldsByAction = legacyQuestionnaire.questions.flatMap(
  ({ position, text }) =>
    [4, 9, 16].includes(position)
      ? []
      : [
          {
            action: 'memberAnswer' + position,
            description:
              'Ответ участника на вопрос «' + text + '». Дословно имя или несколько имён.',
            field: inferenceField(text),
          },
        ],
);
const fields = new Map<string, string>([
  ...questionnaireFieldsByAction.map((item) => [item.action, item.field] as const),
  ['memberInterest', 'interest'],
  ['listInterest', 'interest'],
  ['countInterest', 'interest'],
  ['memberCity', 'city'],
  ['memberOccupation', 'occupation'],
  ['memberMBTI', 'mbti'],
]);
function label(field: string) {
  const key = inferenceField(field);
  if (/^(?:какие хобби|увлечения|интересы)\??$/u.test(key)) return 'interest';
  if (/^какой mbti/u.test(key)) return 'mbti';
  if (/^на кого\/кем/u.test(key)) return 'occupation';
  return key;
}
function includesInterest(value: string, requested: string) {
  const term = inferenceValue('interest', requested);
  return value.split(/[,;\n]/u).some((part) => {
    if (/(?:^|\s)(?:не|нет|ненавижу|бросил[аи]?)(?:\s|$)/iu.test(part)) return false;
    const phrase = inferenceValue('interest', part);
    return !!term && (' ' + phrase.replace(/[.!?]+$/u, '') + ' ').includes(' ' + term + ' ');
  });
}
export function participantAnswer(
  storage: Storage,
  scope: ConnectionScope,
  action: string,
  argument?: string,
  mentions: readonly UserId[] = [],
) {
  const custom = action === 'memberField';
  const field =
    custom && argument && !birthdayField(argument) ? label(argument) : fields.get(action);
  if (!field) return;
  const registry = publicNames(storage, scope);
  const rows = registry.rows;
  const single = action.startsWith('member');
  const namesAsked = argument?.split(/\s+и\s+|,\s*/iu);
  const people = !single
    ? []
    : mentions.length
      ? mentions.map((id) => selectParticipant(rows, true, undefined, id))
      : custom
        ? []
        : (namesAsked?.map((name) => selectParticipant(rows, registry.complete, name)) ?? []);
  const response = (text: string, ids: readonly number[] = []) => ({
    text,
    signature: JSON.stringify([text, ids]),
  });
  if (single && (!people.length || people.length > 10 || people.includes(undefined)))
    return response('Уточните участника упоминанием в этой беседе.');
  if (!single && !argument) return response('Какое именно увлечение искать?');
  const facts = lifecycleBackend(storage).transaction(scope, (db) =>
    selectCurrentFacts(db, scope, { kind: 'roster' }, Date.now())
      .filter(
        (fact) =>
          publiclyVisibleFact(fact) &&
          !fact.stale &&
          label(fact.row.question ?? fact.row.fieldKey) === field,
      )
      .map(({ row }) => row)
      .filter((row) =>
        single
          ? people.includes(row.userId)
          : row.sourceKind === 'self' && includesInterest(row.value, argument!),
      ),
  );
  if (!facts.length) return response('В доступных анкетах и профилях нет подходящих сведений.');
  const ids = facts.map((row) => row.id);
  const name = (row: (typeof rows)[number]) => safeName(row.address ?? row.name, row.user);
  if (single) {
    const answers = rows
      .filter((row) => people.includes(row.user))
      .map((row) => {
        const values = [
          ...new Set(facts.filter((fact) => fact.userId === row.user).map((fact) => fact.value)),
        ].join(', ');
        return (people.length === 1 ? '' : name(row) + ' — ') + (values || 'нет доступного ответа');
      });
    return response(answers.join('\n'), ids);
  }
  const users = new Set(facts.map((row) => row.userId));
  const names = rows.filter((row) => users.has(row.user)).map(name);
  return response(
    (action === 'countInterest'
      ? 'По доступным данным — ' + names.length + '.'
      : names.join(', ')) + (registry.complete ? '' : ' Состав беседы проверен не полностью.'),
    ids,
  );
}
