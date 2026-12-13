import { duringTool } from '../core/chat-queue/attempt-topics';
import type { ChannelAdapter } from '../contracts/index';
import type { AuthorizationContext } from '../contracts/authorization';
import type { GeneratedPhotoPublication } from '../contracts/image-generation';
import type { Storage } from '../storage/types';
import type { QueueCompletion, QueueHandlerInput } from '../core/chat-queue/types';
import type { LlmRequest } from '../llm/types';
import { createAttemptSummary } from '../core/agent-loop/summary';
import type { AgentLoopOutcome } from '../core/agent-loop/types';
import { decideMediaRequest, type MediaModel } from './media-decision';
import { standaloneImageSize } from '../contracts/image-generation';
import { unquotedParts } from '../core/author-text';
import { createToolRegistry } from '../tools/registry';
import { imageGenerationTool } from '../tools/image-generation';
import { describeImageLimit, type ImageGeneration } from './image-generation';

const requestOpening =
  /^(?:(?:пенек|пнек|а|ну|ты|вы|мне|нам|теперь|тогда|сейчас|пожалуйста)[\s,!:—.-]+)+/u;
const politeOpening = /^(?:с?можешь|с?можете|(?:не\s+)?мог(?:ла|ли)?\s+бы)(?:\s+ли)?[\s,]+/u;
const imperative = /^(?:нарисуй(?:те)?|сгенерируй(?:те)?|сделай(?:те)?|создай(?:те)?)\s+/u;
const infinitive = /^(?:нарисовать|сгенерировать|сделать|создать)\s+/u;
const imageNoun = /^(?:(?:мне|нам)\s+)?(?:фото|иллюстрацию|рисунок|изображение|картинку)\s+/u;
const unavailable = 'Не получилось создать рисунок. Попробуй повторить просьбу.';
const uncertain =
  'Не удалось подтвердить результат генерации. Этот запрос учитывается в лимите рисунков.';

export function requestsImage(text: string): boolean {
  const beginning = (unquotedParts(text)[0] ?? '').trim().replace(requestOpening, '');
  const polite = politeOpening.exec(beginning);
  const request = polite
    ? beginning.slice(polite[0].length).replace(requestOpening, '')
    : beginning;
  const action = (polite ? infinitive : imperative).exec(request);
  if (!action) return false;
  return action[0].startsWith('нарис') || imageNoun.test(request.slice(action[0].length));
}

export function imageAnswers(
  options: MediaModel & {
    storage: Storage;
    adapter: ChannelAdapter;
    context: (input: {
      scope: QueueHandlerInput['scope'];
      userId: import('../contracts/index').UserId;
    }) => AuthorizationContext;
    session: (scope: QueueHandlerInput['scope']) => string;
    model: string;
    generation: ImageGeneration;
    disclosed: (work: QueueHandlerInput) => boolean;
  },
) {
  return async (work: QueueHandlerInput, resumeOnly = false): Promise<QueueCompletion | null> => {
    if (!work.route || work.route.kind === 'initiative') return null;
    const message = await options.storage.contextMessages.get(work.scope, work.messageId);
    if (message?.role !== 'user' || (!resumeOnly && !requestsImage(message.text))) return null;
    const start = Date.now();
    const usage = createAttemptSummary();
    const initial = options.generation(work, work.messageId, true);
    const existing = initial.progress.read();
    if (resumeOnly && (!existing?.standalone || !existing.caption)) return null;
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
    const input: LlmRequest = {
      system:
        'Ты Пенёк. ' +
        (await options.mediaHelp(work)) +
        '\nЕсли всю просьбу выполняет один рисунок, вызови generate_image. Передай только описание рисунка. Для справки, уточнения или отказа ответь участнику текстом.',
      messages: [{ role: 'user', text: JSON.stringify({ user_request: message.text }) }],
      tools,
      maxOutputTokens: 1200,
      sessionId: options.session(work.scope),
      signal: work.signal,
    };
    const decision = await decideMediaRequest(
      options,
      work,
      input,
      [work.messageId],
      progress.current,
      usage,
    );
    if (decision.kind === 'cancelled') return { outcome: 'interrupted' };
    if (decision.kind !== 'action') return finish(decision);
    const outcome = await duringTool(work, decision.call, () =>
      registry.execute(decision.call, tools, false, undefined, () =>
        work.recordMetric?.('main_tool', 1),
      ),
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
