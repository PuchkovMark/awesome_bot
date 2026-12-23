import { formPage, type FormStates } from '../tools/questionnaire-status';
import type { PublicParticipant } from '../tools/participants';
import type { EvaluationResult } from './types';

export function checkQuestionnaireLists(): EvaluationResult {
  const members: PublicParticipant[] = Array.from({ length: 120 }, (_, i) => ({
    user: `test:${i + 1}`,
    name: i < 2 ? 'Саша' : 'Человек ' + i,
    present: true,
    interests: [],
    sourceIds: [],
  }));
  const states: FormStates = new Map(
    members.map(({ user }, i) => [user, i === 119 ? 'unknown' : i % 2 ? 'filled' : 'empty']),
  );
  const view = { complete: true, members };
  const result = (args: Record<string, unknown>) => JSON.parse(formPage(view, states, args).text);
  const first = result({ forms: 'empty' });
  const second = result({ forms: 'empty', cursor: first.next });
  const checks = [
    ['Сколько анкет заполнено?', result({ forms: 'counts' }).filled === 59],
    [
      'Кто ещё не заполнил?',
      first.total === 60 && first.incomplete && first.participants.length === 10,
    ],
    [
      'Кто дальше?',
      second.participants.every(
        (p: { name: string }) =>
          !first.participants.some((r: { name: string }) => r.name === p.name),
      ),
    ],
    ['Саша уже заполнил?', Boolean(result({ forms: 'person', query: 'Саша' }).clarify)],
  ] as const;
  return {
    scenarioId: 'questionnaire-status',
    scenarioRevision: 1,
    model: null,
    prompt: null,
    outcome: checks.every(([, ok]) => ok) ? 'passed' : 'failed',
    reason: null,
    criteria: checks.map(([id, ok]) => ({
      id,
      outcome: ok ? 'passed' : 'failed',
      reason: ok ? 'matched' : 'mismatch',
    })),
  };
}
