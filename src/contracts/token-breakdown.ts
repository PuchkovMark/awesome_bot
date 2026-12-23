import type { SplitAmounts } from './cabinet-reports';
export const purposes = [
  'main',
  'subagent',
  'initiative',
  'profile_update',
  'gate_name',
  'gate_initiative',
  'summary',
  'recap',
  'fragment',
  'day',
  'rolling',
  'mode',
  'other',
  'legacy',
] as const;
export type Purpose = (typeof purposes)[number];
export type PurposeHint = Extract<
  Purpose,
  'mode' | 'recap' | 'fragment' | 'day' | 'rolling' | 'summary'
>;
export interface AttemptDetail {
  readonly use?: PurposeHint;
  readonly retry?: boolean;
  readonly estimate?: { history: number; schema: number; tool: number };
}
export interface CostRow extends SplitAmounts {
  purpose: Purpose;
  reasoning: string;
  withoutReasoning: string;
  repeats: string;
  estimates?: { history: string; schema: string; tool: string };
}
export const workStates = ['direct', 'pending', 'confirmed', 'static', 'none'] as const;
export const workOutcomes = [
  'running',
  'delivered',
  'failed',
  'unknown',
  'interrupted',
  'completed',
] as const;
export interface WorkCosts {
  state: (typeof workStates)[number];
  outcome: (typeof workOutcomes)[number];
  count: number;
  waiting: number;
  mode: number | null;
  firstPlan: number | null;
  total: number | null;
  pause: number;
  assembly: number;
  upload: number;
  delivery: number | null;
  sends: number;
  stages: { number: number; ms: number | null; tool: number; rows: CostRow[] }[];
}
export const waitReasons = [
  'unknown',
  'quota',
  'output',
  'time',
  'batch',
  'busy',
  'access',
  'ready',
] as const;
export interface SummaryCosts {
  confirmed: string;
  reserved: string;
  hits: number;
  retries: number;
  ready: { fragment: number; day: number; rolling: number };
  readyThrough: number | null;
  pending: number | null;
  reason: (typeof waitReasons)[number];
}
export interface PurposeReport {
  startedAt: number | null;
  rows: CostRow[];
  work: WorkCosts[];
  summary?: SummaryCosts;
}
