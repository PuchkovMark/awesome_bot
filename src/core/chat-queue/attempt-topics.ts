import type { ModelStep } from '../../contracts/chat-metrics';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { LlmRequest, LlmToolCall } from '../../llm/types';
import { requestMedia, type MediaTopic } from '../../contracts/media-activity';
import type { QueueHandlerInput } from './types';

interface Origin {
  work: QueueHandlerInput;
  key: string;
  session: string;
  id: string;
  topics: Set<MediaTopic>;
}
interface JobTopics {
  calls: WeakMap<LlmToolCall, Origin>;
  results: Map<string, Set<MediaTopic>>;
  requests: WeakMap<LlmRequest, { key: string; branch: number }>;
}
const jobs = new WeakMap<QueueHandlerInput, JobTopics>();
const executing = new AsyncLocalStorage<Origin>();
function state(work: QueueHandlerInput): JobTopics {
  let current = jobs.get(work);
  if (!current) {
    current = { calls: new WeakMap(), results: new Map(), requests: new WeakMap() };
    jobs.set(work, current);
  }
  return current;
}
const resultId = (session: string, branch: number, id: string) =>
  JSON.stringify([session, branch, id]);
/** Только подтверждённые входы конкретной отправленной попытки. Текст запроса не классифицируется. */
export function sentAttempt(
  work: QueueHandlerInput,
  key: string,
  request: LlmRequest,
  step?: ModelStep,
) {
  if (!work.tagAttempt) return;
  const job = state(work);
  const branch = step?.executor === 'subagent' ? step.branch : -1;
  job.requests.set(request, { key, branch });
  const topics = new Set(request[requestMedia]);
  for (const message of request.messages) {
    if (message.role === 'user' && (message.image || message.images)) topics.add('image');
    if (message.role === 'tool')
      for (const kind of job.results.get(resultId(request.sessionId, branch, message.callId)) ?? [])
        topics.add(kind);
  }
  for (const kind of topics) work.tagAttempt(key, kind);
}
export function offeredCalls(
  work: QueueHandlerInput,
  key: string,
  request: LlmRequest,
  calls: readonly LlmToolCall[],
) {
  if (!work.tagAttempt) return;
  const job = state(work);
  for (const call of calls) {
    const origin: Origin = {
      work,
      key,
      session: request.sessionId,
      id: call.id,
      topics: new Set(),
    };
    job.calls.set(call, origin);
    job.results.set(
      resultId(origin.session, job.requests.get(request)?.branch ?? -1, call.id),
      origin.topics,
    );
  }
}
export function duringTool<T>(work: QueueHandlerInput, call: LlmToolCall, run: () => T): T {
  const origin = jobs.get(work)?.calls.get(call);
  return origin ? executing.run(origin, run) : run();
}
export function markToolTopic(work: QueueHandlerInput, kind: MediaTopic) {
  const origin = executing.getStore();
  if (origin?.work !== work || origin.topics.has(kind)) return;
  origin.topics.add(kind);
  work.tagAttempt?.(origin.key, kind);
}
export function markRequestTopic(
  work: QueueHandlerInput,
  request: LlmRequest | undefined,
  kind: MediaTopic,
) {
  const key = request && jobs.get(work)?.requests.get(request)?.key;
  if (key) work.tagAttempt?.(key, kind);
}
