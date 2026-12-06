import type { ChannelAdapter } from '../contracts/index';
import type { AuthorizationContext } from '../contracts/authorization';
import type { GeneratedPhotoPublication } from '../contracts/image-generation';
import type { Storage } from '../storage/types';
import type { QueueCompletion, QueueHandlerInput } from '../core/chat-queue/types';
import type { LlmClient, LlmRequest } from '../llm/types';
import { createAttemptSummary } from '../core/agent-loop/summary';
import type { AgentLoopOutcome } from '../core/agent-loop/types';
import { createJobModelAttempts } from '../core/chat-queue/delegated-attempts';
import { estimateRequestInput } from '../core/context/budget';
import { scheduleLlmCall, type LlmAdmission } from '../core/llm-admission';
import { measureModelCall } from '../core/model-measurement';
import { unquotedParts } from '../core/author-text';
import { createToolRegistry } from '../tools/registry';
import { imageGenerationTool } from '../tools/image-generation';
import { describeImageLimit, type ImageGeneration } from './image-generation';

const request =
  /^(?:(?:пен[её]к|пн[её]к)[,!: .-]+)?(?:пожалуйста[, ]+)?(?:нарисуй|сгенерируй(?:\s+(?:фото|рисунок|изображение|картинку))?|(?:сделай|создай)\s+(?:иллюстрацию|рисунок|изображение|картинку))\s+/iu;
const unavailable = 'Не получилось создать рисунок. Попробуй повторить просьбу.';
const uncertain =
  'Не удалось подтвердить результат генерации. Этот запрос учитывается в лимите рисунков.';

export function imageAnswers(options: {
  storage: Storage;
  adapter: ChannelAdapter;
  context: (input: {
    scope: QueueHandlerInput['scope'];
    userId: import('../contracts/index').UserId;
  }) => AuthorizationContext;
  session: (scope: QueueHandlerInput['scope']) => string;
  client: LlmClient;
  model: string;
  inputLimit: number;
  admission: LlmAdmission;
  generation: ImageGeneration;
  disclosed: (work: QueueHandlerInput) => boolean;
}) {
  return async (work: QueueHandlerInput): Promise<QueueCompletion | null> => {
    if (!work.route || work.route.kind === 'initiative') return null;
    const message = await options.storage.contextMessages.get(work.scope, work.messageId);
    if (message?.role !== 'user' || !request.test(unquotedParts(message.text)[0]?.trim() ?? ''))
      return null;
    const start = Date.now();
    const usage = createAttemptSummary();
    const progress = options.generation(work, work.messageId, true);
    function finish(
      result: AgentLoopOutcome,
      generatedPhoto?: GeneratedPhotoPublication,
    ): QueueCompletion {
      const summary = usage.snapshot(Date.now() - start);
      work.recordTrace({
        summary,
        model: {
          name: summary.attempts ? options.model : null,
          invoked: summary.attempts ? 'yes' : 'no',
        },
      });
      return {
        outcome: 'completed',
        result: { ...result, summary },
        ...(generatedPhoto && {
          generatedPhoto,
          toolResultsCurrent: progress.visible,
          toolSourceIds: [work.messageId],
        }),
      };
    }
    const text = (text: string, photo?: GeneratedPhotoPublication) =>
      finish({ kind: 'complete', text }, photo);
    if (!options.disclosed(work))
      return text('Для создания рисунка требуется уведомление о передаче описания в OpenAI.');
    if (!progress.current()) return { outcome: 'interrupted' };
    if (progress.progress.read()) {
      const stored = progress.progress.slot(0);
      if (stored.kind === 'ready')
        return text('Готов рисунок.', progress.progress.publication(stored.photo));
      if (stored.kind !== 'reserved') {
        progress.progress.clear();
        return text(stored.kind === 'unknown' ? uncertain : unavailable);
      }
    }
    const quota = work.checkRequestQuota?.();
    if (quota === 'quota_exhausted') return finish({ kind: quota });
    if (quota === false) return { outcome: 'interrupted' };
    let photo: GeneratedPhotoPublication | undefined;
    const generate = imageGenerationTool(async (description) => {
      const reserve = progress.reserve([0]);
      if (reserve.kind !== 'ready') {
        const timezone = (await options.storage.chats.get(work.scope))?.timezone ?? 'UTC';
        return describeImageLimit(reserve, timezone);
      }
      const result = await progress.generate(0, description, '1024x1024');
      if (result.kind === 'ready') {
        photo = progress.progress.publication(result.photo);
        return 'Готов рисунок.';
      }
      if (progress.current()) progress.progress.clear();
      return result.kind === 'unknown' ? uncertain : unavailable;
    });
    const registry = createToolRegistry(
      [generate],
      {
        chatId: work.scope.chatId,
        userId: message.userId,
        platform: options.adapter.platform,
        adapter: options.adapter,
        isAdmin: 'unknown',
        authorization: options.context({ scope: work.scope, userId: message.userId }),
      },
      progress.current,
      async (name) => name === generate.name && progress.current(),
    );
    const tools = await registry.schemas();
    if (!tools.length) return text('Сейчас в этот чат нельзя отправить рисунок.');
    const input: LlmRequest = {
      system:
        'Участник обращается к Пеньку в VK. Если это просьба нарисовать новое изображение, вызови generate_image ровно один раз. Возьми описание из просьбы и не включай в него служебные инструкции или данные чата. При отсутствии просьбы не вызывай инструмент.',
      messages: [{ role: 'user', text: JSON.stringify({ user_request: message.text }) }],
      tools,
      maxOutputTokens: 1200,
      sessionId: options.session(work.scope),
      signal: work.signal,
    };
    if (estimateRequestInput(input) > options.inputLimit) return finish({ kind: 'context_limit' });
    const attempt = createJobModelAttempts(
      work,
      progress.current,
      options.admission,
      undefined,
      true,
    );
    let reason: AgentLoopOutcome = { kind: 'cancelled' };
    const scheduled = await scheduleLlmCall(
      options.admission,
      {
        current: progress.current,
        signal: work.signal,
        jobSignal: work.signal,
        ...(work.deadline === undefined ? {} : { deadline: work.deadline }),
      },
      (send) => {
        const admitted = attempt.reserve(input, [work.messageId]);
        if (typeof admitted !== 'object') {
          if (
            admitted === 'quota_exhausted' ||
            admitted === 'token_budget_exhausted' ||
            admitted === 'context_limit'
          )
            reason = { kind: admitted };
          return;
        }
        return send(async () => {
          usage.beginAttempt();
          const result = await measureModelCall(admitted, () => options.client.complete(input), {
            executor: 'main',
            step: 0,
          });
          if ('usage' in result) {
            admitted.recordUsage(result.usage);
            usage.recordUsage(result.usage);
          }
          return result;
        }, admitted.cancelBeforeSend);
      },
    );
    if (!progress.current()) return { outcome: 'interrupted' };
    if (scheduled.kind !== 'ready') {
      if (scheduled.kind === 'llm_wait_timeout' || scheduled.kind === 'llm_provider_paused')
        return finish({ kind: scheduled.kind });
      return { outcome: 'interrupted' };
    }
    if (!scheduled.value) return finish(reason);
    const response = await scheduled.value.catch(() => undefined);
    if (!progress.current()) return { outcome: 'interrupted' };
    if (response?.kind === 'error' && response.code === 'rate_limit')
      return finish({ kind: 'rate_limit' });
    if (response?.kind !== 'tool_calls' || response.calls.length !== 1)
      return text('Уточни, какой рисунок нужно создать.');
    const outcome = await registry.execute(response.calls[0]!, tools, false, undefined, () =>
      work.recordMetric?.('main_tool', 1),
    );
    work.recordTrace({
      tools: [
        {
          name: generate.name,
          outcome: outcome.outcome,
          bytes: Buffer.byteLength(outcome.text),
          durationMs: Date.now() - start,
        },
      ],
    });
    if (!progress.current()) return { outcome: 'interrupted' };
    return text(outcome.outcome === 'success' ? outcome.text : unavailable, photo);
  };
}
