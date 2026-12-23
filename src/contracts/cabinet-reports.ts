import type { MediaActivity } from './media-activity';

export const cabinetPeriods = ['today', 'week', 'month', 'year'] as const;
export type CabinetPeriod = (typeof cabinetPeriods)[number];
export interface TokenAmounts {
  input: string;
  output: string;
  unknownInput: string;
  unknownOutput: string;
}
export interface SplitAmounts extends TokenAmounts {
  attempts: string;
}
export interface CabinetTokenBreakdown {
  startedAt: number | null;
  image: SplitAmounts;
  web: SplitAmounts;
  both: SplitAmounts;
  generator: SplitAmounts;
}
export interface CabinetModelTotals {
  steps: string;
  attempts: string;
  errors: string;
  tools: string;
  tokens: TokenAmounts;
}
// Оба поля отсутствуют только у прежнего протокола.
type SampleCounts =
  | { waitingCount: string; processingCount: string }
  | { waitingCount?: never; processingCount?: never };
export interface CabinetReport {
  purposes?: import('./token-breakdown').PurposeReport;
  split: CabinetTokenBreakdown;
  period: CabinetPeriod;
  granularity: 'hour' | 'day' | 'month';
  from: number;
  through: number;
  startedAt: number | null;
  requestsStartedAt: number | null;
  operationsStartedAt: number | null;
  points: {
    at: number;
    requests: string | null;
    images: string | null;
    web: string | null;
    waiting: string | null;
    processing: string | null;
    errors: string | null;
    quota: string | null;
    partial: string | null;
    unknown: string | null;
    tokens: string | null;
    incomplete: boolean;
  }[];
  total:
    | (SampleCounts & {
        requests: string;
        images: string;
        web: string;
        quota: string;
        queueFull: string;
        flood: string;
        expired: string;
        interrupted: string;
        waitingMs: number | null;
        processingMs: number | null;
        delivered: string;
        partial: string;
        unknown: string;
        failed: string;
        main: CabinetModelTotals;
        subagents: CabinetModelTotals;
        started: string;
        finished: string;
        tokens: TokenAmounts;
        background: TokenAmounts;
        initiative: TokenAmounts;
        initiativeDelivered: string;
      })
    | null;
  operations: (MediaActivity & { count: number; meanMs: number | null })[];
}
