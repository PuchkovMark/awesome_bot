import type { ChatId, UserId } from './identifiers';
import type { CabinetPeriod, SplitAmounts } from './cabinet-reports';

export interface MemberChat {
  chatId: ChatId;
  generation: number;
  title: string | null;
  role: 'creator' | 'admin';
  todayMessages?: number;
}
export interface MemberChatList {
  chats: MemberChat[];
  next: ChatId | null;
}
export const memberSortFields = ['messages', 'requests', 'lastMessage'] as const;
export type MemberSort = (typeof memberSortFields)[number];
export interface MemberPage {
  sort: MemberSort;
  direction: 'asc' | 'desc';
  offset: number;
  limit: 10 | 25 | 50;
  asOf?: number;
}
export type MemberSection =
  { section: 'movements' | 'messages' } | ({ section: 'activity' } & MemberPage);
type MemberTarget = {
  operation: 'members';
  chatId: ChatId;
  generation: number;
  view: 'owner' | 'local';
  period: CabinetPeriod;
};
export type MemberQuery =
  | { operation: 'member_chats'; after?: ChatId }
  | (MemberTarget & ({ section?: undefined; after?: UserId } | MemberSection));
export type Coverage = 'complete' | 'partial' | 'none';
export interface MessageCount {
  count: number | null;
  coverage: Coverage;
}
export interface MessageTimeline {
  total: MessageCount;
  points: (MessageCount & { at: number })[];
  weekdays: MessageCount[]; // С понедельника по воскресенье.
}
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
  totalMembers?: number;
  earliestKnownMovement?: number | null;
  messageTimeline?: MessageTimeline;
}
