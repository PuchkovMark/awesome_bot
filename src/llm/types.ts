import { requestMedia, type MediaTopic } from '../contracts/media-activity';
import type { ObjectParameterSchema } from '../contracts/json';
import type { MessageImage } from '../contracts/message-image';

/** Только транспортные данные. Разрешения и execute остаются в харнесе. */
export interface LlmToolDescription {
  readonly name: string;
  readonly description: string;
  readonly parameters: ObjectParameterSchema;
}
export interface LlmToolCall {
  readonly id: string;
  readonly name: string;
  /** Непрозрачная строка: клиент не разбирает JSON аргументов. */
  readonly arguments: string;
}
export type LlmMessage =
  | { readonly role: 'user'; readonly text: string; readonly image?: MessageImage }
  | {
      readonly role: 'assistant';
      readonly text?: string;
      readonly toolCalls?: readonly LlmToolCall[];
    }
  | { readonly role: 'tool'; readonly callId: string; readonly text: string };
// Внутренняя оценка одного задания. В транспортный JSON попадают только
// явно выбранные поля из prepareRequest.
export const requestMeter = Symbol('requestMeter');
export type RequestMeter = (request: LlmRequest) => number;
export interface LlmRequest {
  readonly [requestMeter]?: RequestMeter;
  readonly [requestMedia]?: readonly MediaTopic[];
  readonly system: string;
  readonly messages: readonly LlmMessage[];
  readonly tools?: readonly LlmToolDescription[];
  readonly maxOutputTokens: number;
  /** Вычислен доверенным компонентом; не часть текста модели. */
  readonly sessionId: string;
  readonly signal?: AbortSignal;
}
export interface LlmUsage {
  readonly input: number | null;
  readonly output: number | null;
}
export type LlmResponse = (
  | { readonly kind: 'complete'; readonly text: string }
  | { readonly kind: 'incomplete'; readonly text: string }
  | { readonly kind: 'refused' }
  | { readonly kind: 'empty'; readonly finishReason?: 'length' | 'stop' }
  | {
      readonly kind: 'tool_calls';
      readonly calls: readonly LlmToolCall[];
      readonly text: string | null;
    }
) & { readonly usage: LlmUsage };
export type LlmErrorCode =
  | 'context_length'
  | 'invalid_request'
  | 'authentication'
  | 'forbidden'
  | 'rate_limit'
  | 'server'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'invalid_response'
  | 'unsupported_response'
  | 'response_too_large'
  | 'http';
export interface LlmFailure {
  readonly kind: 'error';
  readonly code: LlmErrorCode;
  readonly message: string;
  /** UTC unix ms для HTTP 429 с корректным Retry-After. */
  readonly retryAt?: number;
}
export type LlmResult = LlmResponse | LlmFailure;
export interface LlmClient {
  complete(request: LlmRequest): Promise<LlmResult>;
}
/** Совместим с AppConfig.llm; создание не читает окружение. */
export interface LlmConfig {
  readonly provider: 'opencode';
  readonly apiKey: string;
  readonly model: string;
}
export type LlmFetch = (url: string, init: RequestInit) => Promise<Response>;
export interface LlmClientOptions {
  readonly mainConversation?: boolean;
  readonly fetch?: LlmFetch;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
}
