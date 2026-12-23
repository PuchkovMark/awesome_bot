import type { ChatId } from './identifiers';
import type { ConnectionScope } from './lifecycle';
import type { VersionRef } from './versioning';

/** Назначение задаёт приложение, а не аргументы инструмента. */
export type ReplyPurpose =
  | 'intro'
  | 'greeting'
  | 'invitation'
  | 'control'
  | 'status'
  | 'questionnaireReceipt'
  | 'plan'
  | 'reminder'
  | 'notice'
  | 'action'
  | 'documentLimit'
  | 'documentFallback'
  | 'caption'
  | 'imageCaption'
  | 'editCaption'
  | 'drawingIssue'
  | 'recap'
  | 'drawingDenied'
  | 'drawingUnknown'
  | 'voiceClarify'
  | 'drawingAsk'
  | 'drawingPhoto'
  | 'drawingMeme'
  | 'drawingAttachment'
  | 'searchClarify'
  | 'searchNotCalled';

export type SubmissionReceipt =
  | { readonly outcome: 'saved' | 'partial'; readonly recorded: number }
  | { readonly outcome: 'duplicate' | 'empty' | 'denied' | 'unknown' };

export interface ReplyFacts {
  readonly submission?: SubmissionReceipt;
  readonly context?: string;
  readonly kind: ReplyPurpose;
  readonly text: string;
}

export interface ReplyRequest extends ReplyFacts {
  /** Каждое обращение к модели захватывается заданием до начала подготовки. */
  readonly singleAttempt?: true;
  readonly initiative?: true;
  readonly reconcileOnly?: boolean;
  readonly chatId: ChatId;
  readonly scope?: ConnectionScope;
  readonly signal?: AbortSignal;
  readonly current?: () => boolean;
  /** Устойчивый ключ операции, если её можно восстановить после рестарта. */
  readonly key?: string;
}

export interface AuthoredReply {
  /** Временный сбой подготовки. Не даёт права повторять внешнее действие. */
  readonly retryableWording?: true;
  readonly origin: 'model' | 'technical';
  readonly chatId: ChatId;
  readonly version: VersionRef | null;
  readonly text: string;
  readonly current: () => boolean;
}

export type PersonaReplies = (input: ReplyRequest) => Promise<AuthoredReply | undefined>;

type Outcome = 'model' | 'replay' | 'unavailable' | 'invalid' | 'quota' | 'cancelled';
export interface WordingMeasurement {
  readonly outcome: Outcome;
  readonly durationMs: number;
  readonly waitMs: number;
  readonly modelMs: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly version: number | null;
}
