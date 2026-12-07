import type { ReminderSchedule } from './time';

export interface ReminderDraft {
  readonly needs: 'time' | 'zone' | 'skipped' | 'overlap' | 'text';
  readonly date?: string | undefined;
  readonly schedule?: ReminderSchedule | undefined;
  readonly explicitTimezone?: string | undefined;
  readonly choices?: readonly [number, number] | undefined;
  readonly chosenAt?: number | undefined;
  readonly timeExample?: string | undefined;
}

export type ReminderFields =
  | { readonly draft: ReminderDraft; readonly text: string }
  | {
      readonly dueAt: number;
      readonly timezone: string;
      readonly text: string;
      readonly confirmation: (id: number) => readonly string[];
      readonly scheduleKey?: string;
    };
