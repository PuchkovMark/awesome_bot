import type { PassportSection } from '../../contracts/chat-passport';
import type { PreparedPassport } from './passport';
import type { PreparedCards } from './participant-cards';
import type { AddressPreferenceReference } from '../../contracts/index';
import type { GlobalVersionRef, VersionRef } from '../../contracts/versioning';
import type { AgentLoopInput } from '../agent-loop/types';
import type { PhotoPreparationFailure, PreparedPhotoAccess } from './message-photo';
export type PreparationFailure =
  | PhotoPreparationFailure
  | 'missing_system_prompt'
  | 'static_budget_too_small'
  | 'current_message_too_large'
  | 'internal_error';
export interface ContextMetadata {
  readonly version: GlobalVersionRef;
  readonly cutoffId: number;
  readonly messageIds: readonly number[];
  readonly layerBytes: Readonly<{ system: number; environment: number; messages: number }>;
  readonly estimatedTokens: number;
  readonly persona?: { readonly version: VersionRef; readonly bytes: number };
  readonly summaries?: readonly { id: number; level: string; bytes: number }[];
  readonly passport?: {
    readonly sections: readonly PassportSection[];
    readonly estimatedTokens: number;
  };
  readonly scanned: number;
  readonly historyTruncated: boolean;
  readonly reply: 'none' | 'included' | 'truncated' | 'unavailable';
  readonly absentLayers: readonly string[];
}
export type PreparationResult =
  | {
      readonly kind: 'ready';
      readonly meter?: import('../../llm/types').RequestMeter;
      readonly input: Omit<AgentLoopInput, 'signal'>;
      readonly metadata: ContextMetadata;
      readonly timezone?: string;
      readonly authorLabels?: readonly string[];
      readonly addressPreference?: AddressPreferenceReference;
      readonly participantCards?: PreparedCards;
      readonly passport?: PreparedPassport;
      readonly summaries?: import('./summaries').PreparedSummaries;
      readonly conversation?: { readonly sources: readonly number[]; current(): boolean };
      readonly verifyForwarded?: (signal: AbortSignal) => Promise<boolean>;
      readonly photoAccess?: PreparedPhotoAccess;
      readonly photoFailure?: PhotoPreparationFailure;
    }
  | { readonly kind: 'failed'; readonly reason: PreparationFailure }
  | { readonly kind: 'cancelled' | 'unavailable' | 'deadline_exceeded' };
