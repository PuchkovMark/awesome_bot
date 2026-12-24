import type { LlmErrorCode, LlmUsage } from '../../llm/types';
import type { ModelAttemptMeter } from '../../contracts/chat-metrics';
import type { RecapAction } from '../chat-summaries/recap-period';
import type { QuestionImages } from '../../contracts/message-image';

export type AgentLoopMessage =
  | ({ readonly role: 'user'; readonly text: string } & QuestionImages)
  | { readonly role: 'assistant'; readonly text: string };
export interface AgentLoopInput {
  readonly system: string;
  readonly messages: readonly AgentLoopMessage[];
  readonly maxOutputTokens: number;
  readonly sessionId: string;
  readonly signal?: AbortSignal;
}
export interface AgentLoopOptions {
  readonly maxSteps?: number;
  /** Включает первую попытку шага. */
  readonly maxAttemptsPerStep?: number;
  readonly timeoutMs?: number;
  readonly retryDelayMs?: number;
  readonly retryServerErrors?: boolean;
}
export interface TokenCounter {
  readonly knownTokens: number | null;
  readonly unknownAttempts: number;
  readonly overflowed: boolean;
}
export interface AgentLoopSummary {
  readonly errorCode?: AgentLoopErrorCode;
  /** После отклонения всей порции запрошен повторный выбор. Допуск проверяется отдельно. */
  readonly mixedToolCalls?: true;
  readonly responseRecovery?: {
    readonly stop: 'length' | 'spent' | 'stop' | 'empty' | 'context';
    readonly outcome: 'recovered' | 'partial' | 'stopped';
    readonly pages: number;
  };
  readonly steps: number;
  readonly attempts: number;
  readonly attemptsPerStep: readonly number[];
  readonly durationMs: number;
  readonly usage: { readonly input: TokenCounter; readonly output: TokenCounter };
}
export type AgentLoopErrorCode =
  | Exclude<LlmErrorCode, 'rate_limit' | 'cancelled'>
  | 'invalid_input'
  | 'client_failure'
  | 'mixed_tool_calls';
export interface AttemptReservation extends ModelAttemptMeter {
  readonly recordUsage: (usage: LlmUsage) => void;
}
export type AttemptAdmission =
  | boolean
  | AttemptReservation
  | 'quota_exhausted'
  | 'context_limit'
  | 'token_budget_exhausted'
  | 'initiative_budget_exhausted'
  | 'context_stale';
export type AgentLoopOutcome =
  | {
      readonly kind: 'complete';
      readonly text: string;
      /** Только дословный ответ основной модели, включая её аргумент для публикации. */
      readonly fromModel?: true;
      readonly recipient?: import('../../contracts/adapter').ReplyRecipient;
    }
  | { readonly kind: 'incomplete'; readonly partialText: string }
  | {
      readonly kind:
        | 'refused'
        | 'empty'
        | 'rate_limit'
        | 'llm_wait_timeout'
        | 'llm_provider_paused'
        | 'quota_exhausted'
        | 'context_limit'
        | 'token_budget_exhausted'
        | 'initiative_budget_exhausted'
        | 'tools_not_supported'
        | 'step_limit'
        | 'cancelled'
        | 'deadline_exceeded';
    }
  | { readonly kind: 'attempt_limit'; readonly lastErrorCode: 'server' }
  | { readonly kind: 'error'; readonly code: AgentLoopErrorCode; readonly message: string };
export type AgentLoopResult = AgentLoopOutcome & {
  readonly summary: AgentLoopSummary;
  readonly contextRecovery?: true;
};
export type AgentLoopExecution =
  | AgentLoopResult
  | {
      readonly kind: 'recap_action';
      readonly action: RecapAction;
      readonly summary: AgentLoopSummary;
    };
export interface AgentLoop {
  run(input: AgentLoopInput): Promise<AgentLoopExecution>;
}

export interface TaskCompletion {
  readonly queueFull?: true;
  readonly authored?: {
    readonly text: string;
    readonly version: import('../../contracts/versioning').VersionRef | null;
    readonly technical?: boolean;
  };
  readonly outcome: 'completed' | 'interrupted';
  readonly result?: AgentLoopResult;
  readonly resumeLongTask?: true;
  readonly longTaskFinal?: true;
  readonly answerCaption?: string;
  readonly answerFormat?: 'pdf' | 'txt';
  readonly toolSourceIds?: readonly number[];
  readonly toolResultsCurrent?: () => boolean;
}

/** Исход запуска без чтений определяет исполнитель. */
export interface CalculationResult {
  readonly kind: 'calculation';
  readonly outcome: 'success' | 'failed';
  readonly text: string;
}

export type DrawingQuestion = Extract<
  import('../../contracts/persona-reply').ReplyPurpose,
  `drawing${string}`
>;

/** Доверенный сеанс инструментов одного задания. Параметры модели не содержат этот порт. */
export interface LoopTools {
  readonly initiative?: boolean;
  onToolChoiceRetry?(steps: number): void;
  catalogRetry?(call: import('../../llm/types').LlmToolCall): string | undefined;
  readonly longTask?: {
    runStage?(
      signal: AbortSignal,
      execute: (instruction: string) => Promise<AgentLoopExecution>,
    ): Promise<AgentLoopExecution | undefined>;
    /** Только для этапа работы. Разметку вызова нельзя засчитывать как написанный раздел. */
    needsSectionText?(text: string): boolean;
    prepare(): Promise<TaskCompletion | undefined>;
    finish(
      result: AgentLoopResult,
      sources: readonly number[],
    ): Promise<TaskCompletion | undefined>;
  };
  optimize?(
    request: import('../../llm/types').LlmRequest,
    step: number,
    canSummarize: boolean,
  ): Promise<import('../../llm/types').LlmRequest>;
  readonly recovery?: import('./response-recovery').RecoveryOptions;
  imageOrder?(): { description: string; original: string; edit: boolean } | undefined;
  imageWording?(): DrawingQuestion | undefined;
  wordToolResult?(
    kind: DrawingQuestion | 'searchNotCalled' | 'searchClarify' | 'documentLimit',
    text: string,
    current: () => boolean,
  ): ReturnType<import('../../contracts/persona-reply').PersonaReplies>;
  documentOrder?(): import('../../contracts/document-operation').DocumentOrder | undefined;
  readonly fileCreation?: {
    quotaNotice?(): string | undefined;
    observe(
      request: import('../../llm/types').LlmRequest,
      calls: readonly import('../../llm/types').LlmToolCall[],
    ): void;
    readonly previous?: AgentLoopSummary | undefined;
    restore?(
      request: import('../../llm/types').LlmRequest,
    ): readonly import('../../llm/types').LlmToolCall[] | 'stale';
    publication(
      summary: AgentLoopSummary,
    ): import('../../contracts/message-document').DocumentPublication | undefined;
  };
  verifyReminderRead?(signal: AbortSignal): Promise<boolean>;
  privateReminderAnswer?(text: string, current: () => boolean): Promise<boolean>;
  readonly reminderToolNames?: readonly string[];
  archivePhotos?():
    | { ids: number[]; photos: import('../../contracts/presentation-image').PresentationImage[] }
    | undefined;
  webAnswer?(text: string): import('../../contracts/presentation-image').WebAnswer;
  verifySources?(signal: AbortSignal): Promise<boolean>;
  readonly actionToolNames?: readonly string[];
  actionAnswer?(): import('../message-router/action-answer').ActionPublication | undefined;
  completedAction?(): boolean;
  topicReceipt?(): import('../../contracts/conversation-topic').TopicReceipt | undefined;
  topicResponse?(text: string): string;
  /** Окончательные данные, доступные модели после добавления карточек, паспорта и сводок. */
  observeContext?(text: string): void;
  decorate?(
    request: import('../../llm/types').LlmRequest,
    index: number,
  ): import('../../llm/types').LlmRequest;
  readonly recapToolNames?: readonly string[];
  schemas(
    request: import('../../llm/types').LlmRequest,
  ): Promise<readonly import('../../llm/types').LlmToolDescription[]>;
  current(): boolean;
  readyForAnswer?(lastStep: boolean): boolean;
  noteAttempted?(): boolean;
  feedbackBranch?(): readonly { author?: string; text?: string; bot?: boolean }[];
  compact?(
    request: import('../../llm/types').LlmRequest,
    recovery: boolean,
    lastStep: boolean,
    options: { step: number; deadline: number; cause: 'provider' | 'tool' | 'admission' },
  ): Promise<import('../../llm/types').LlmRequest | 'context_limit' | undefined>;
  modelFailure?(): 'rate_limit' | 'llm_wait_timeout' | 'llm_provider_paused' | undefined;
  helperSteps(): number;
  /** Для принятых просьб вместо общего числа шагов проверяем продвижение. */
  dataVersion?(): string | number;
  stepLimit?(): number;
  beginBatch(
    request: import('../../llm/types').LlmRequest,
    pending: readonly string[],
    parentSteps: number,
    isLoopCurrent: () => boolean,
  ): void;
  execute(
    call: import('../../llm/types').LlmToolCall,
    issued: readonly import('../../llm/types').LlmToolDescription[],
  ): Promise<
    | string
    | CalculationResult
    | RecapAction
    | { kind: 'tool_overflow' }
    | { kind: 'reminder_handled' }
    | { kind: 'task_handled' }
    | { kind: 'file_answer'; text: string }
    | { kind: 'topic_answer'; text: string; fromModel?: true }
    | { kind: 'action_answer'; text: string; fromModel?: true }
    | {
        kind: 'addressed_answer';
        text: string;
        target: import('../../contracts/adapter').ReplyRecipient;
      }
  >;
  subjectIds?(): readonly import('../../contracts/index').UserId[];
  sourceIds(): readonly number[];
  trace(): readonly {
    name: string;
    searchDenial?: import('../../contracts/reply-diagnostics').SearchDenial;
    outcome: 'success' | 'denied' | 'failed';
    bytes: number;
    durationMs: number;
  }[];
  labels(): readonly string[];
  helperSummary?(): ReadonlyArray<readonly import('../../llm/types').LlmUsage[]>;
}
