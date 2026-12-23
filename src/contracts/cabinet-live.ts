import type { CabinetTarget } from './cabinet-bot';

export type CabinetWatch = {
  operation: 'watch';
  view: 'local' | 'owner';
  cursor?: string;
} & (CabinetTarget | { chatId?: never; generation?: never });

export interface CabinetLiveSnapshot {
  cursor: string;
  changes: Partial<
    Record<
      | 'list'
      | 'mine'
      | 'settings'
      | 'messages'
      | 'movements'
      | 'participants'
      | 'reports'
      | 'diagnostics'
      | 'budget',
      string
    >
  >;
}
