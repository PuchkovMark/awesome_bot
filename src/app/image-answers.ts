import { duringTool } from '../core/chat-queue/attempt-topics';
import type { ChannelAdapter } from '../contracts/index';
import type { AuthorizationContext } from '../contracts/authorization';
import type { GeneratedPhotoPublication } from '../contracts/image-generation';
import type { Storage } from '../storage/types';
import type { QueueCompletion, QueueHandlerInput } from '../core/chat-queue/types';
import { createAttemptSummary } from '../core/agent-loop/summary';
import type { AgentLoopOutcome } from '../core/agent-loop/types';
import { ownOrder, type MediaAccess } from './media-decision';
import { standaloneImageSize } from '../contracts/image-generation';
import { createToolRegistry } from '../tools/registry';
import { imageGenerationTool } from '../tools/image-generation';
import { describeImageLimit, type ImageGeneration } from './image-generation';

const unavailable = 'Не получилось создать рисунок. Попробуй повторить просьбу.';
const uncertain =
  'Не удалось подтвердить результат генерации. Этот запрос учитывается в лимите рисунков.';

export function imageAnswers(
  options: MediaAccess & {
    storage: Storage;
    adapter: ChannelAdapter;
    context: (input: {
      scope: QueueHandlerInput['scope'];
      userId: import('../contracts/index').UserId;
    }) => AuthorizationContext;
    model: string;
    generation: ImageGeneration;
    disclosed: (work: QueueHandlerInput) => boolean;
  },
) {
  return async (work: QueueHandlerInput): Promise<QueueCompletion | null> => {
    if (!work.route || work.route.kind === 'initiative') return null;
    const message = await options.storage.contextMessages.get(work.scope, work.messageId);
    if (!message) return null;
    const order = ownOrder(work, message, options.groupId);
    const start = Date.now();
    const usage = createAttemptSummary();
    const initial = options.generation(work, work.messageId, true);
    const existing = initial.progress.read();
    if (order?.command !== 'нарисуй' && (!existing?.standalone || !existing.caption)) return null;
    const progress =
      existing && existing.material_id !== work.messageId
        ? options.generation(work, existing.material_id, true)
        : initial;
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
    if (
      message.role !== 'user' ||
      message.senderBot !== false ||
      !(await options.authorized(work.scope, message.userId))
    )
      return text('Сейчас в этот чат нельзя отправить рисунок.');
    if (!options.disclosed(work))
      return text('Для создания рисунка требуется уведомление о передаче описания в OpenAI.');
    if (!progress.current()) return { outcome: 'interrupted' };
    if (progress.progress.read()) {
      const stored = progress.progress.slot(0);
      if (stored.kind === 'ready')
        return text(
          existing?.caption ?? 'Готов рисунок.',
          progress.progress.publication(stored.photo),
        );
      if (stored.kind !== 'reserved') {
        progress.progress.clear();
        return text(stored.kind === 'unknown' ? uncertain : unavailable);
      }
    }
    if (order?.command !== 'нарисуй') return text(unavailable);
    if (
      message.attachmentCount ||
      order.input.length > 1800 ||
      Buffer.byteLength(order.input) > 6000
    )
      return text('Для одного рисунка отправь /нарисуй и описание до 1800 знаков без вложений.');
    const quota = work.checkRequestQuota?.();
    if (quota === 'quota_exhausted') return finish({ kind: quota });
    if (quota === false) return { outcome: 'interrupted' };
    let photo: GeneratedPhotoPublication | undefined;
    const generate = imageGenerationTool(async (description) => {
      if (
        description !== order.input ||
        !(await options.authorized(work.scope, message.userId)) ||
        !progress.current()
      )
        return unavailable;
      const reserve = progress.reserve([0]);
      if (reserve.kind !== 'ready') {
        const timezone = (await options.storage.chats.get(work.scope))?.timezone ?? 'UTC';
        return describeImageLimit(reserve, timezone);
      }
      const result = await progress.generate(0, description, standaloneImageSize);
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
    const call = {
      id: 'direct-image-order',
      name: generate.name,
      arguments: JSON.stringify({ description: order.input }),
    };
    const outcome = await duringTool(work, call, () =>
      registry.execute(call, tools, false, undefined, () => work.recordMetric?.('main_tool', 1)),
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
