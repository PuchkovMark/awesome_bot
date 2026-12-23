import type { UserId } from './identifiers';
import type { ConnectionScope } from './lifecycle';
export type ModerationAction = { id: string; user: UserId } & (
  | { kind: 'kick'; joinedAt: number }
  | { kind: 'delete'; messageId: string; timestamp: number }
  | { kind: 'check' }
);
export type ModerationStatus = 'confirmed' | 'rejected' | 'unknown';
export type Moderate = (
  scope: ConnectionScope,
  request: ModerationAction,
  current: () => boolean,
  signal: AbortSignal,
) => Promise<ModerationStatus>;
