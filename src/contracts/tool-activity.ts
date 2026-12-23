/** Только имя из реально выданного реестра. Аргументы и результат остаются у инструмента. */
export type ToolActor = 'main' | 'helper' | 'code';
export type ToolOutcome = 'success' | 'failed' | 'denied';
export type BeginTool = (name: string) => ((outcome: ToolOutcome) => void) | undefined;

export const activityKinds = [
  'all',
  'images',
  'search',
  'products',
  'weather',
  'documents',
  'reminders',
  'helpers',
] as const;
export type ActivityKind = (typeof activityKinds)[number];
export interface ActivityQuery {
  readonly view: 'summary' | 'events';
  readonly kind: ActivityKind;
  readonly operation?: string;
  readonly user?: import('./identifiers').UserId;
  readonly reply?: string;
  readonly offset: number;
  readonly from: number;
  readonly through: number;
}

export interface ActivityPage {
  readonly data: Record<string, unknown>;
  readonly sources: readonly number[];
  readonly subjects: readonly import('./identifiers').UserId[];
}

export const toolBatch = { main: 64, helper: 32, codeReads: 8 } as const;
export const researchReserve = 110;
export const reminderLimit = 10;
