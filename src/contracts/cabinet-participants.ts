import type { ChatId, UserId } from './identifiers';
import type { CabinetPeriod, SplitAmounts } from './cabinet-reports';

export interface MemberChat {
  chatId: ChatId;
  generation: number;
  title: string | null;
  role: 'creator' | 'admin';
}
export interface MemberChatList {
  chats: MemberChat[];
  next: ChatId | null;
}
export type MemberQuery =
  | { operation: 'member_chats'; after?: ChatId }
  | {
      operation: 'members';
      chatId: ChatId;
      generation: number;
      view: 'owner' | 'local';
      period: CabinetPeriod;
      after?: UserId;
    };
export type Coverage = 'complete' | 'partial' | 'none';
export interface MemberMovement {
  joined: number;
  departed: number;
  voluntary: number;
  removed: number;
  joinedPeople: number;
  departedPeople: number;
  net: number;
}
export interface MemberActivity {
  user: UserId;
  name: string | null;
  messages: number | null;
  lastMessage: number | null;
  requests: number | null;
  model: SplitAmounts | null;
  generator: SplitAmounts | null;
}
export interface MemberReport {
  period: CabinetPeriod;
  from: number;
  through: number;
  granularity: 'hour' | 'day' | 'month';
  people: number | null;
  snapshotAt: number | null;
  rosterComplete: boolean;
  coverage: { movements: Coverage; messages: Coverage; requests: Coverage; tokens: Coverage };
  starts: { movements: number; messages: number | null; requests: number; tokens: number };
  total: MemberMovement | null;
  points: { at: number; coverage: Coverage; joined: number | null; departed: number | null }[];
  intervals: { from: number; through: number; joined: number; departed: number }[];
  members: MemberActivity[];
  next: UserId | null;
}
