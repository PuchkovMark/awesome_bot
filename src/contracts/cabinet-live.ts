import type { RefreshTopic } from './cabinet-refresh';
import type { CabinetTarget } from './cabinet-bot';

export type CabinetWatch = {
  operation: 'watch';
  view: 'local' | 'owner';
  cursor?: string;
  guard?: true;
  topic?: RefreshTopic;
} & (CabinetTarget | { chatId?: never; generation?: never });

export interface CabinetLiveSnapshot {
  cursor: string;
  guard?: string;
  topic?: RefreshTopic;
  changes: Partial<
    Record<
      | 'list'
      | 'mine'
      | 'profile'
      | 'polls'
      | 'memory'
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
