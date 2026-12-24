export const answerChecks = ['retrieval', 'evidence', 'action', 'answer', 'delivery'] as const;
export type AnswerCheck = (typeof answerChecks)[number];
export type AnswerSignals = Partial<Record<AnswerCheck, boolean>>;
export type AnswerScores = Partial<Record<AnswerCheck, 0 | 1 | null>>;
export const scoreRevision = 1;
export function isAnswerCheck(value: unknown): value is AnswerCheck {
  return answerChecks.some((name) => name === value);
}
