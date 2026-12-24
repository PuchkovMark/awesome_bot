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
  directory?: MemberDirectory;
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
  form?: Exclude<FormFilter, 'all'>;
  user: UserId;
  name: string | null;
  messages: number | null;
  lastMessage: number | null;
  requests: number | null;
  model: SplitAmounts | null;
  generator: SplitAmounts | null;
}
export interface MessageChecks {
  confirmed: number | null;
  pending: number;
  unavailable: number;
  excluded: number;
  expired: boolean;
}
export interface MemberReport {
  period: CabinetPeriod;
  from: number;
  through: number;
  granularity: 'hour' | 'day' | 'month';
  people: number | null;
  snapshotAt: number | null;
  rosterComplete: boolean;
  coverage: {
    movements: Coverage;
    messages: Coverage;
    requests: Coverage;
    tokens: Coverage;
  };
  starts: {
    movements: number;
    messages: number | null;
    requests: number;
    tokens: number;
  };
  total: MemberMovement | null;
  points: {
    at: number;
    coverage: Coverage;
    joined: number | null;
    departed: number | null;
  }[];
  intervals: {
    from: number;
    through: number;
    joined: number;
    departed: number;
  }[];
  members: MemberActivity[];
  next: UserId | null;
  totalMembers?: number;
  forms?: Record<FormFilter, number>;
  missingNames?: boolean;
  earliestKnownMovement?: number | null;
  messageChecks?: MessageChecks;
  messageTimeline?: MessageTimeline;
}

export interface MemberStatistics {
  timeline: MessageTimeline;
  lastMessage: number | null;
  movements: {
    change: 'joined' | 'removed' | 'left' | 'absent';
    earliest: number;
    latest: number;
    exact: number;
  }[];
  changes: number;
  startedAt: number;
  actions: { operation: string; outcome: string; amount: number }[];
  tokens: (SplitAmounts & {
    purpose: string;
    media: number;
    errors: number;
    retries: number;
  })[];
  orderKinds: { image: number; web: number; both: number };
}

export type FormFilter = 'all' | 'filled' | 'empty' | 'unknown';
export interface MemberDirectory {
  search: string;
  form: FormFilter;
}
export type MemberSelection = Omit<MemberTarget, 'operation'> & {
  user: UserId;
};
export type MemberRead =
  | (MemberSelection & { operation: 'member_card'; offset: number })
  | (MemberSelection & {
      operation: 'member_image';
      key: string;
      preview: boolean;
    });
export interface MemberGallery {
  count: number;
  edits: number;
  partial: boolean;
  available: number | null;
  items: {
    id: number;
    kind: 'drawing' | 'edit';
    created: number;
    expires: number;
  }[];
  next: number | null;
}
export type MemberUpdate = MemberSelection & {
  operation: 'member_check' | 'member_stats' | 'member_gallery';
  offset: number;
};
export function isMemberUpdate(q: import('./cabinet-bot').CabinetQuery): q is MemberUpdate {
  return memberUpdate(q.operation);
}
export function memberUpdate(op: unknown): op is MemberUpdate['operation'] {
  return op === 'member_check' || op === 'member_stats' || op === 'member_gallery';
}
export type MemberMetrics = Omit<MemberCardData, 'profile' | 'profileVersion' | 'gallery'>;
export type MemberDrawings = Pick<
  MemberCardData,
  keyof MemberSelection | 'offset' | 'from' | 'through' | 'gallery'
>;
export type MemberPermission = Omit<MemberDrawings, 'gallery'> & {
  profileVersion: string;
  status: MemberCardData['profile']['status'];
  drawings: number[];
};
export interface MemberCardData extends MemberSelection {
  profileVersion?: string;
  from: number;
  through: number;
  role: 'admin' | 'member' | 'unknown';
  activity: MemberActivity;
  coverage: MemberReport['coverage'];
  starts: MemberReport['starts'];
  profile: {
    status: Exclude<FormFilter, 'all'>;
    pairs: { question: string; answer: string }[];
    picture: string | null;
    restricted: boolean;
  };
  stats: MemberStatistics;
  gallery: MemberGallery;
  offset: number;
}
export interface MemberImageData extends MemberSelection {
  key: string;
  preview: boolean;
  mediaType: 'image/jpeg' | 'image/png';
  base64: string;
}
