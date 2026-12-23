import { canCaptionImage } from './persona-reply';
import { vkAddressedText } from '../channels/vk/normalize';
import { duringTool } from '../core/chat-queue/attempt-topics';
import type { ChannelAdapter } from '../contracts/index';
import type { AuthorizationContext } from '../contracts/authorization';
import type { GeneratedPhotoPublication } from '../contracts/image-generation';
import type { Storage } from '../storage/types';
import type {
  QueueCompletion,
  QueueHandlerInput,
  SelectedImageOrder,
} from '../core/chat-queue/types';
import { createAttemptSummary } from '../core/agent-loop/summary';
import type { AgentLoopOutcome } from '../core/agent-loop/types';
import { ownOrder, ownText, type MediaAccess } from './media-decision';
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
    prepare: (
      work: QueueHandlerInput,
    ) => Promise<import('../core/context/types').PreparationResult>;
    disclosed: (work: QueueHandlerInput) => boolean;
  },
) {
  return async (
    work: QueueHandlerInput,
    selected?: SelectedImageOrder,
  ): Promise<QueueCompletion | null> => {
    if (!work.route || work.route.kind === 'initiative') return null;
    const message = await options.storage.contextMessages.get(work.scope, work.messageId);
    if (!message) return null;
    if (
      selected &&
      (!ownText(work, message) ||
        selected.original !== message.text ||
        (!selected.edit && message.attachmentCount))
    )
      return { outcome: 'interrupted' };
    const edit = selected?.edit;
    if (edit && edit.access.sourceId !== work.messageId) {
      const parent =
        message.replyToMessageId &&
        (await options.storage.contextMessages.reply(
          work.scope,
          message.replyToMessageId,
          work.messageId,
          16,
        ));
      if (!parent || parent.id !== edit.access.sourceId) return { outcome: 'interrupted' };
    }
    const order = selected
      ? {
          command: 'нарисуй',
          input: edit
            ? vkAddressedText(message.text, options.groupId).withoutMention.trim()
            : selected.description,
        }
      : ownOrder(work, message, options.groupId);
    const start = Date.now();
    const usage = createAttemptSummary();
    const initial = options.generation(work, work.messageId, true);
    const existing = initial.progress.read();
    if (order?.command !== 'нарисуй' && !existing?.standalone) return null;
    const source = existing?.material_id ?? edit?.access.sourceId ?? work.messageId;
    if (edit && source !== edit.access.sourceId) return { outcome: 'interrupted' };
    const progress = source === work.messageId ? initial : options.generation(work, source, true);
    let access = edit?.access;
    function finish(
      result: AgentLoopOutcome,
      generatedPhoto?: GeneratedPhotoPublication,
    ): QueueCompletion {
      const summary = selected?.summary ?? usage.snapshot(Date.now() - start);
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
        ...(result.kind === 'complete' && {
          drawingWording: generatedPhoto
            ? access
              ? 'editCaption'
              : 'imageCaption'
            : 'drawingIssue',
        }),
        ...(generatedPhoto && {
          generatedPhoto,
          toolResultsCurrent: progress.visible,
          toolSourceIds: [...new Set([work.messageId, source])],
          ...(access && { photoAccess: access }),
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
      if (stored.kind === 'ready') {
        // Правка привязана к исходному ответу или к вложению в самой просьбе.
        if (!access && (source !== work.messageId || message.attachmentCount)) {
          const prepared = await options.prepare(work);
          if (prepared.kind !== 'ready' || prepared.photoAccess?.sourceId !== source)
            return { outcome: 'interrupted' };
          access = prepared.photoAccess;
        }
        return text(
          access ? 'Готово, фото отредактировано.' : 'Готов рисунок.',
          progress.progress.publication(stored.photo),
        );
      }
      if (stored.kind !== 'reserved') {
        progress.progress.clear();
        return text(stored.kind === 'unknown' ? uncertain : unavailable);
      }
    }
    if (order?.command !== 'нарисуй') return text(unavailable);
    if (
      !order.input ||
      (!edit && message.attachmentCount) ||
      order.input.length > 1800 ||
      Buffer.byteLength(order.input) > 6000
    )
      return text(
        edit
          ? 'Опиши правку в пределах 1800 знаков.'
          : 'Опиши один рисунок в пределах 1800 знаков без вложений.',
      );
    const quota = work.checkRequestQuota?.();
    if (quota === 'quota_exhausted') return finish({ kind: quota });
    if (quota === false) return { outcome: 'interrupted' };
    if (
      !canCaptionImage(
        options.storage,
        work.scope,
        work.route.isGroupChat,
        edit ? 'editCaption' : 'imageCaption',
      )
    )
      return finish({ kind: 'token_budget_exhausted' });
    let photo: GeneratedPhotoPublication | undefined;
    const generate = imageGenerationTool(async (description) => {
      if (
        description !== order.input ||
        !(await options.authorized(work.scope, message.userId)) ||
        !progress.current()
      )
        return unavailable;
      if (edit && (await edit.access.verify(work.signal, progress.current)) !== 'current')
        return 'Не удалось проверить исходное фото.';
      const reserve = progress.reserve([0]);
      if (reserve.kind !== 'ready') {
        const timezone = (await options.storage.chats.get(work.scope))?.timezone ?? 'UTC';
        return describeImageLimit(reserve, timezone);
      }
      const caption = edit ? 'Готово, фото отредактировано.' : 'Готов рисунок.';
      const result = await progress.generate(0, description, standaloneImageSize, edit?.image);
      if (result.kind === 'ready') {
        photo = progress.progress.publication(result.photo);
        return caption;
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
      registry.execute(
        call,
        tools,
        false,
        undefined,
        selected ? undefined : () => work.recordMetric?.('main_tool', 1),
        selected ? undefined : work.toolActivity?.main,
      ),
    );
    if (!selected)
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
