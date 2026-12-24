import type { BotRole } from './index';
export interface CommandAction {
  readonly action: string;
  readonly description: string;
  readonly syntax?: string;
  readonly minimumRole?: BotRole;
  readonly chat?: 'private' | 'group';
  readonly textOnly?: boolean;
  readonly argument?: 'text' | 'person' | 'topic' | 'time' | 'interval' | 'date' | 'number';
}
export interface CommandProposal {
  readonly action: string;
  readonly argument?: string;
}
