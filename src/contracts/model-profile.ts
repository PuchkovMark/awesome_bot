export const modelEffort = {
  answer: 'max',
  persona: 'max',
  document: 'max',
  gate: 'low',
  helper: 'low',
  recap: 'low',
  profile: 'low',
  questionnaire: 'low',
  routing: 'low',
  compression: 'low',
  memory: 'low',
  service: 'low',
} as const;
export type ModelRole = keyof typeof modelEffort;

export interface ModelTrace {
  readonly traceId: string;
  readonly role: ModelRole;
  readonly effort: (typeof modelEffort)[ModelRole];
}

export function isModelRole(value: unknown): value is ModelRole {
  return typeof value === 'string' && Object.hasOwn(modelEffort, value);
}

export function isModelTraceId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value) && value !== '0'.repeat(32);
}
