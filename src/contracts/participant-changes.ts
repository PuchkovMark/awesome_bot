import type { UserId } from './identifiers';

export const changeDirections = ['joined', 'departed', 'left', 'removed'] as const;
export type ChangeDirection = (typeof changeDirections)[number];
export type MovementQuery = { from: number; through: number; at: number; names?: ChangeDirection };
type Departures = { voluntary: number; removed: number };
type Numbers = Departures & {
  joined: number;
  departed: number;
  joinedPeople: number;
  departedPeople: number;
  net: number;
};
export type NamedMovement = Departures & { joined: number; unknown: number };
export interface MovementData {
  snapshot: { people: number; at: number; current: boolean } | null;
  coverage: 'complete' | 'partial' | 'none';
  observed: readonly { from: number; through: number }[];
  moreIntervals: boolean;
  total: Numbers | null;
  uncertain: { joined: number; departed: number };
  people: readonly (NamedMovement & { user: UserId })[];
  namedCount: number;
}
export type ParticipantChangesRequest =
  { subject: 'size' } | { subject: 'changes'; period: string; names?: ChangeDirection };
