import type { PollMaintenance } from './maintenance';
import type {
  AddressPreferenceReference,
  ChatId,
  ConnectionScope,
  PollCheckpoint,
} from '../../contracts/index';
import type {
  RoutedQueueCallback,
  RoutedAdmission,
  RoutedAdmissionGuard,
  QueueAdmission,
  QueueConfig,
  QueueDecision,
  QueueOutcome,
  QueueStats,
} from '../../storage/queue-types';
import type { SafeLogger } from '../../logger/types';
import type { Storage, MessageInput } from '../../storage/index';
import type { ChatLimits } from '../chat-limits/config';
import type { AttemptAdmission } from '../agent-loop/types';
import type { TokenReservation } from '../../storage/token-budget-store';
import type { LlmRecovery, LlmRecoverySettings } from '../llm-recovery';
import type { JobMetricEvent } from '../../contracts/chat-metrics';
export type {
  QueueAdmission,
  QueueConfig,
  QueueDecision,
  QueueOutcome,
  QueueStats,
} from '../../storage/queue-types';
export interface QueueHandlerInput {
  readonly authorCheck?: true;
  readonly authorReserve?: true;
  readonly resumedRequest?: true;
  readonly resumingRecap?: true;
  readonly longTurn?: number;
  readonly standaloneTask?: true;
  readonly observer?: import('../response-tracing/reply-observer').ReplyObserver;
  readonly jobId: number;
  /** Монотонный срок задания. После ожидания модели читать заново. */
  readonly deadline?: number | undefined;
  /** Приостановить отсчёт на вызов модели. Возобновление возвращает длительность ожидания. */
  readonly pauseForModel?: () => () => number;
  readonly voiceTranscript?: string;
  readonly voiceAnswer?: true;
  readonly voiceReply?: import('./voice').VoiceReply;
  readonly recordTrace: (
    update: Partial<
      Pick<
        import('../../storage/trace-types').TracePayload,
        | 'tools'
        | 'model'
        | 'prompt'
        | 'context'
        | 'contextRecovery'
        | 'contextRecoveryCause'
        | 'summary'
        | 'preparationFailure'
        | 'resultKind'
      >
    >,
  ) => void;
  readonly scope: ConnectionScope;
  readonly messageId: number;
  readonly signal: AbortSignal;
  readonly route: import('../../storage/queue-types').RouteMetadata | null;
  readonly isCurrent: () => boolean;
  readonly followupQuestionId?: number;
  readonly initiativeEvidenceId?: number;
  readonly checkRequestQuota?: () => boolean | 'quota_exhausted';
  readonly documentQuota?: {
    reserve(): import('../../storage/document-quota-store').DocumentQuotaAdmission;
    start(): boolean | 'quota_exhausted';
    release(): void;
  };
  readonly tagAttempt?: (key: string, kind: 'image' | 'web') => void;
  readonly toolActivity?: Readonly<
    Record<
      import('../../contracts/tool-activity').ToolActor,
      import('../../contracts/tool-activity').BeginTool
    >
  >;
  readonly observeMedia?: import('../../contracts/media-activity').ObserveMedia;
  readonly recordMedia?: (kind: 'image' | 'web') => void;
  readonly recordMetric?: (event: JobMetricEvent, ordinal: number) => void;
  readonly admitModelAttempt?: (
    allow: () => boolean,
    contextIds?: readonly number[],
    reservation?: TokenReservation,
    finalBudget?: import('../../storage/token-budget-store').FinalBudget,
  ) => AttemptAdmission;
}
export type QueueHandler = (input: QueueHandlerInput) => Promise<QueueOutcome | QueueCompletion>;
export interface SelectedImageOrder {
  readonly original: string;
  readonly description: string;
  readonly summary: import('../agent-loop/types').AgentLoopSummary;
  readonly edit?: {
    readonly image: import('../../contracts/message-image').MessageImage;
    readonly access: import('../context/message-photo').PreparedPhotoAccess;
  };
}

export interface QueueCompletion {
  readonly interruptionReason?: 'address_preference_changed';
  readonly queueFull?: true;
  readonly drawingWording?: 'drawingIssue' | 'imageCaption' | 'editCaption';
  readonly authored?: {
    readonly text: string;
    readonly version: import('../../contracts/versioning').VersionRef | null;
    readonly technical?: boolean;
  };
  readonly longTaskFinal?: true;
  readonly answerCaption?: string;
  readonly answerFormat?: 'pdf' | 'txt';
  readonly feedbackContext?: { readonly data: unknown; readonly ids: readonly number[] };
  readonly reviewableReply?: true;
  readonly actionAnswer?: import('../message-router/action-answer').ActionPublication;
  readonly photoRevoked?: true;
  readonly webSources?: readonly string[];
  readonly webSelection?: readonly import('../../contracts/shown-item').ShownItem[];
  readonly webProducts?: import('../../contracts/presentation-image').ProductSelection;
  readonly researchPending?: true;
  /** Старая отложенная публикация может не знать шаблона. */
  readonly archivedIds?: readonly number[];
  readonly localMeme?: true | { readonly scene: string };
  readonly foundPhotos?: readonly import('../../contracts/presentation-image').PresentationImage[];
  readonly generatedPhoto?: import('../../contracts/image-generation').GeneratedPhotoPublication;
  readonly verifyToolSources?: (signal: AbortSignal) => Promise<boolean>;
  readonly voiceAccess?: import('./voice').PreparedVoiceAccess;
  readonly photoAccess?: import('../context/message-photo').PreparedPhotoAccess;
  readonly resumeRecap?: true;
  readonly durableRecap?: true;
  readonly document?: import('../../contracts/message-document').DocumentPublication;
  readonly durableDocument?: true;
  readonly documentPrompt?: import('../../storage/document-sources').DocumentPrompt;
  readonly resumeDocument?: true;
  readonly resumeLongTask?: true;
  readonly recipient?: import('../../contracts/adapter').ReplyRecipient;
  readonly topicReceipt?: import('../../contracts/conversation-topic').TopicReceipt;
  readonly recapSources?: {
    readonly current: () => boolean;
    readonly sourceIds: readonly number[];
  };
  readonly recapReply?: import('../../storage/recap-clarifications').RecapReply;
  readonly subjectIds?: readonly import('../../contracts/index').UserId[];
  readonly toolSourceIds?: readonly number[];
  readonly toolResultsCurrent?: () => boolean;
  readonly passportCurrent?: () => boolean;
  readonly participantCards?: {
    readonly current: () => boolean;
    readonly sourceIds: readonly number[];
  };
  readonly outcome: QueueOutcome;
  readonly preparationFailure?: import('../context/types').PreparationFailure;
  readonly result?: import('../agent-loop/types').AgentLoopResult;
  readonly authorLabels?: readonly string[];
  readonly addressPreference?: AddressPreferenceReference;
  readonly initiativeDenial?: import('../../storage/queue-types').InitiativeDenial;
}
export interface QueueSettlement extends Omit<
  QueueHandlerInput,
  | 'recordTrace'
  | 'jobId'
  | 'admitModelAttempt'
  | 'checkRequestQuota'
  | 'documentQuota'
  | 'recordMetric'
> {
  readonly jobId?: number;
  readonly route: import('../../storage/queue-types').RouteMetadata | null;
  readonly isCurrent: () => boolean;
  readonly admitFeedback?: QueueHandlerInput['admitModelAttempt'];
  readonly explainFailure?: (
    fact: string,
    observe?: (
      outcome: NonNullable<import('../../storage/trace-types').TracePublication['feedback']>,
    ) => void,
  ) => Promise<string | undefined>;
}
export interface ChatQueueOptions {
  readonly tracing: Pick<import('../response-tracing/config').TraceConfig, 'messageRetentionDays'> &
    Partial<import('../response-tracing/config').TraceConfig>;
  readonly onStarted?: (work: Pick<QueueHandlerInput, 'scope' | 'signal' | 'isCurrent'>) => void;
  readonly onSettled?: (work: QueueSettlement, completion: QueueCompletion) => Promise<void>;
  readonly storage: Storage;
  readonly handler: QueueHandler;
  readonly config?: Partial<QueueConfig>;
  readonly logger?: SafeLogger;
  readonly limits?: Partial<ChatLimits>;
  readonly responseRate?: import('../chat-limits/response-rate-config').ResponseRateConfig;
  readonly tokenBudget?: boolean;
  readonly llmRecovery?: LlmRecoverySettings;
  readonly authorWorkControl?: boolean;
  readonly autonomousReplies?: boolean;
  readonly groupReplyGate?: boolean;
  /** У привязанного к платформе воркера проверка непрерывности предшествует выдаче работы. */
  readonly platform?: string;
}
export interface ReceivedInput {
  isCurrent(): boolean;
  complete(): void;
}

export interface ChatQueue {
  readonly autonomousReplies?: boolean;
  readonly llmRecovery?: LlmRecovery;
  readonly signal: AbortSignal;
  isRunning(): boolean;
  isDrained(): boolean;
  pollCheckpoint(stream: string): PollCheckpoint;
  promoteGroupReply?(scope: ConnectionScope, messageId: number): 'queued' | 'full' | 'closed';
  readonly responseBudget?: import('../../storage/queue-types').ResponsePublicationBudget;
  wakeHistoryMaintenance?(): void;
  readonly pollMaintenance: PollMaintenance;
  taskChanged?(scope: ConnectionScope, jobId: number, cancel: boolean): void;
  start(): Promise<void>;
  registerInput(
    chatId: ChatId,
    scope: ConnectionScope | undefined,
    current: () => boolean,
  ): ReceivedInput | undefined;
  admit(
    scope: ConnectionScope,
    message: MessageInput,
    decision: QueueDecision,
  ): Promise<QueueAdmission>;
  admitRouted(
    scope: ConnectionScope,
    message: MessageInput,
    decision: RoutedQueueCallback,
    guard?: RoutedAdmissionGuard,
    serviceInput?: true,
    received?: ReceivedInput,
    voiceId?: number,
  ): Promise<RoutedAdmission>;
  stop(inputSignal?: AbortSignal): Promise<void>;
  traceStats(): Readonly<Record<import('../response-tracing/metrics').TraceEvent, number>>;
  stats(): QueueStats;
}
