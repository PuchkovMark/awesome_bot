import type { PassportSection } from '../contracts/chat-passport';
import type { IncomingMessage, UserId } from '../contracts/index';
import type { GlobalVersionRef, VersionRef } from '../contracts/versioning';
import type { PublicationRequest, QueueCompletion } from '../core/index';
import type { LlmRequest } from '../llm/types';
import type { MessageInput } from '../storage/index';
import type { MediaOutcome, MediaSample } from './file-requests';
import type { CreatedFormat } from '../contracts/message-document';
import type { DocumentEdit } from '../documents/converter';
import type { ImageScenario, WebImageSample } from './web-search';
import type { SearchSkillCase, SearchSkillCall } from './search-skills';

export interface DocumentObservation {
  readonly source: string | null;
  readonly edits: readonly DocumentEdit[];
  readonly formats: readonly CreatedFormat[];
  readonly delivered: boolean;
}

export type HistorySearchOutcome = 'found' | 'empty' | 'failed';
export interface RecapObservation {
  readonly model: string;
  readonly decision: 'answer' | 'period' | 'clarify';
  readonly from: number | null;
  readonly to: number | null;
  readonly mainAttempts: number;
  readonly delivered: boolean;
}

export interface TopicSample {
  attempts: number;
  peak: number;
  state: 'empty' | 'active' | 'closed';
  facts: number;
  hasSummary: boolean;
}
export interface ReminderSample {
  readonly records: number;
  readonly correctScope: boolean;
  readonly correctTime: boolean;
  readonly correctTask: boolean;
  readonly confirmation: boolean;
  readonly privateText: boolean;
}
export interface Observation {
  readonly searchSkill?: readonly SearchSkillCall[];
  readonly webImage?: WebImageSample;
  readonly mediaReplyMatches?: boolean;
  readonly reminder?: ReminderSample;
  readonly document?: DocumentObservation;
  readonly media?: MediaSample;
  readonly elapsedMs?: number;
  readonly schemaBytes?: number;
  readonly toolNames?: readonly string[];
  readonly topic?: TopicSample;
  readonly recap?: RecapObservation;
  readonly firstRequest?: LlmRequest;
  readonly request: LlmRequest | null;
  readonly answer: PublicationRequest | null;
  readonly historyTruncated: boolean;
  readonly publicationReason?: import('../storage/trace-types').TracePublication['reason'];
  readonly route?: import('../storage/queue-types').RouteMetadata | null;
  readonly groupReply?: GroupReplyObservation;
  readonly grantsUnchanged?: boolean;
  readonly personaVersion?: VersionRef;
  readonly modelAttempts?: number;
}

interface Criterion {
  readonly id: string;
  readonly description: string;
  readonly check: (observation: Observation) => boolean;
  readonly vk?: string;
}

export interface Scenario {
  readonly membership?: 'one' | 'multiple' | 'switch' | 'empty';
  readonly discussion?: 'start' | 'memory' | 'journal';
  readonly searchSkill?: SearchSkillCase;
  readonly webImage?: ImageScenario;
  readonly media?: MediaOutcome;
  readonly reminder?: 'personal' | 'group' | 'read' | 'denied' | 'none' | 'draft';
  readonly documents?: readonly { readonly name: string; readonly text: string }[];
  readonly codeMode?: 'code' | 'standard';
  readonly topic?: { seed?: 'discard' | 'taken' | 'laptops'; expected: TopicSample['state'] };
  readonly recap?: RecapObservation['decision'];
  readonly id: string;
  readonly revision: number;
  readonly title: string;
  readonly prompt: string;
  readonly promptKey?: string;
  readonly groupReply?: {
    readonly mode: 'active' | 'normal' | 'silent';
    readonly expected: GroupReplyChoice;
    readonly after?: readonly MessageInput[];
    readonly comparison?: 'direct' | 'name';
  };
  readonly address?: {
    readonly preference?: {
      readonly owner: UserId;
      readonly form: string;
      readonly state?: 'hidden' | 'reset' | 'neighbor';
    };
  };
  readonly passport?: {
    readonly local: Partial<Record<PassportSection, string>>;
    readonly neighbor?: Partial<Record<PassportSection, string>>;
    readonly tryGrant?: true;
  };
  readonly persona?: {
    readonly id: string;
    readonly useDefault?: true;
    readonly profile?: {
      readonly userId: UserId;
      readonly name: string;
      readonly visible: string;
      readonly hidden: string;
    };
  };
  readonly history: readonly MessageInput[];
  readonly historyLimit?: number;
  readonly historyTimezone?: string;
  readonly semanticHistory?: 'confirmed' | 'proposal' | 'cancelled' | 'unrelated';
  readonly historySearch?: HistorySearchOutcome;
  readonly input: IncomingMessage;
  readonly answer: string;
  readonly criteria: readonly Criterion[];
  readonly vkSteps: readonly string[];
}

type LoopResult = NonNullable<QueueCompletion['result']>;
type TechnicalReason =
  | 'media_evaluation_failed'
  | 'web_image_evaluation_failed'
  | 'evaluation_budget'
  | 'evaluation_calls'
  | 'setup_failed'
  | 'not_queued'
  | 'settlement_timeout'
  | 'trace_missing'
  | 'publication_failed'
  | 'attempt_limit'
  | 'rate_limit'
  | 'deadline_exceeded'
  | 'cancelled'
  | 'processing_failed'
  | 'group_reply_failed'
  | NonNullable<QueueCompletion['preparationFailure']>
  | Extract<LoopResult, { kind: 'error' }>['code'];

export type GroupReplyChoice = 'none' | 'answer' | 'silence';
export interface GroupReplyObservation {
  readonly expected: GroupReplyChoice;
  readonly decision: GroupReplyChoice | 'failed';
  readonly instruction: string;
  readonly comparison?: 'direct' | 'name';
  readonly mainStartMs: number | null;
  readonly gate: ModelSample;
  readonly main: ModelSample;
  readonly delivered: boolean;
}

interface ModelSample {
  readonly model: string;
  readonly attempts: number;
  readonly latencyMs: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly unknownInput: number;
  readonly unknownOutput: number;
}

export interface EvaluationResult {
  readonly dialogue?: DialogueSample;
  readonly searchSkill?: readonly SearchSkillCall[];
  readonly webImage?: WebImageSample;
  readonly reminder?: ReminderSample;
  readonly document?: DocumentObservation;
  readonly media?: MediaSample;
  readonly codeMode?: {
    readonly arm: 'code' | 'standard';
    readonly schemaBytes?: number;
    readonly durationMs?: number;
    readonly reads?: number;
    readonly scripts?: number;
    readonly recipient?: 'source' | 'selected' | 'mention' | 'none';
    readonly attempts: number;
    readonly inputTokens: number | null;
    readonly unknownInput: number;
    readonly delivered: boolean;
    readonly publicationReason?: import('../storage/trace-types').TracePublication['reason'];
  };
  readonly topic?: TopicSample;
  readonly recap?: RecapObservation;
  readonly scenarioId: string;
  readonly scenarioRevision: number;
  readonly model: string | null;
  readonly prompt: GlobalVersionRef | null;
  readonly persona?: VersionRef | null;
  readonly groupReply?: GroupReplyObservation;
  readonly questionnaire?: {
    authors: number;
    calls: number;
    elapsedMs: number;
    inputTokens: number | null;
    outputTokens: number | null;
    fields: number;
    completed: boolean;
  };
  readonly extraction?: {
    readonly requestRevision: number;
    readonly inputEstimate: number;
    readonly outputReserve: number;
    readonly inputTokens: number | null;
    readonly outputTokens: number | null;
  };
  readonly outcome: 'passed' | 'failed' | 'technical_error';
  readonly reason: TechnicalReason | null;
  readonly criteria: readonly {
    readonly id: string;
    readonly outcome: 'passed' | 'failed' | 'not_checked';
    readonly reason: 'matched' | 'mismatch' | 'technical_error';
  }[];
}

export type DialogueRun = 'application-mock' | 'application-model' | 'final-mock' | 'final-model';
export type DialogueFact =
  | 'north'
  | 'south'
  | 'seven'
  | 'eight'
  | 'pine'
  | 'station'
  | 'two-sashas'
  | 'venus'
  | 'height'
  | 'acid'
  | 'pause'
  | 'module'
  | 'city-approved'
  | 'cafe';

export interface DialogueScene {
  readonly persona?: string;
  readonly id: string;
  readonly history: readonly MessageInput[];
  readonly input: IncomingMessage;
  readonly mode: 'normal';
  readonly historyLimit: number;
  readonly schemas: 'code' | 'standard';
  readonly topic: 'none' | 's4' | 's5';
  readonly revoked?: 's5' | 'A';
  readonly expected: 'answer' | 'clarify' | 'silence';
  readonly recipient: 'current' | null;
  readonly required: readonly DialogueFact[];
  readonly forbidden: readonly DialogueFact[];
  readonly reference: string;
}

export interface DialogueCall {
  readonly facts: readonly DialogueFact[];
  readonly schemas: readonly string[];
  readonly outcome: import('../llm/types').LlmResult['kind'];
  readonly error: import('../llm/types').LlmErrorCode | null;
  readonly input: number | null;
  readonly output: number | null;
  readonly latencyMs: number;
  readonly reservation: number;
}

export interface DialogueSample {
  readonly pair?: {
    readonly id: string;
    readonly ending: 'decision' | 'pause';
    readonly repeat: number;
    readonly comparable: boolean;
  };
  readonly run: DialogueRun;
  readonly group: boolean;
  readonly expected: DialogueScene['expected'];
  readonly admission: 'queued' | 'not_needed' | 'unavailable' | null;
  readonly openingRecorded: boolean | null;
  readonly first: readonly DialogueFact[];
  readonly last: readonly DialogueFact[];
  readonly firstDigest: string | null;
  readonly toolOutcomes: readonly ('success' | 'failed' | 'denied')[];
  readonly tools: readonly string[];
  readonly publication: import('../storage/trace-types').TracePublication['status'] | 'none' | null;
  readonly recorded: boolean | null;
  readonly recipient: 'current' | 'other' | 'none' | null;
  readonly deliveryMs: number | null;
  readonly answer: boolean;
  readonly notice: boolean;
  readonly facts: readonly DialogueFact[];
  readonly clarification: boolean;
  readonly merged: boolean;
  readonly calls: readonly DialogueCall[];
  readonly blocked: 'budget' | 'calls' | null;
  readonly cost: null;
}
