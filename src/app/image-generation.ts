import { markToolTopic } from '../core/chat-queue/attempt-topics';
import type { GeneratedImageSize, GenerateImage } from '../contracts/image-generation';
import type { Storage } from '../storage/types';
import type { QueueHandlerInput } from '../core/chat-queue/types';
import { documentSources } from '../storage/document-sources';
import { imageGenerationStore, type ImageReserve } from '../storage/image-generation-store';

export function describeImageLimit(
  result: Exclude<ImageReserve, { kind: 'ready' }>,
  timezone: string,
) {
  if (result.kind === 'too_many') return 'За такую серию рисунков не возьмусь.';
  if (result.kind !== 'limit') return 'Запрос на рисунок больше недоступен.';
  const retry = new Intl.DateTimeFormat('ru', {
    timeZone: timezone,
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(Math.ceil(result.retryAt / 60_000) * 60_000);
  return (
    'Доступно новых рисунков: ' +
    result.available +
    '. Для этого заказа пока не хватает мест. Следующая попытка возможна после ' +
    retry +
    ' по времени чата.'
  );
}

export function imageGeneration(
  storage: Storage,
  generate: GenerateImage,
  disclosed: (work: QueueHandlerInput) => boolean,
) {
  const sources = documentSources(storage);
  return (work: QueueHandlerInput, material: number, standalone: boolean) => {
    const progress = imageGenerationStore(storage, work.scope, work.jobId);
    const ids = [...new Set([work.messageId, material])];
    const visible = () => disclosed(work) && sources.visible(work.scope, ids);
    const current = () =>
      !!work.route &&
      work.route.kind !== 'initiative' &&
      !work.signal.aborted &&
      work.isCurrent() &&
      visible();
    return {
      progress,
      visible,
      current,
      reserve(ordinals: readonly number[]): ImageReserve {
        if (!current()) return { kind: 'unavailable' };
        work.recordMedia?.('image');
        markToolTopic(work, 'image');
        const result = progress.reserve(ordinals, material, standalone);
        for (const ordinal of ordinals)
          work.observeMedia?.(
            {
              operation: 'image_order',
              source: standalone ? 'answer' : 'slide',
              outcome:
                result.kind === 'limit' || result.kind === 'too_many'
                  ? 'quota'
                  : result.kind === 'ready'
                    ? 'ok'
                    : 'failed',
            },
            'order:' + ordinal,
          );
        return result;
      },
      async generate(
        ordinal: number,
        description: string,
        size: GeneratedImageSize,
        source?: import('../contracts/message-image').MessageImage,
      ) {
        if (!current()) return { kind: 'unavailable' } as const;
        const saved = progress.slot(ordinal);
        if (saved.kind !== 'reserved') return saved;
        if (!progress.attempt(ordinal)) return { kind: 'unavailable' } as const;
        work.observeMedia?.(
          {
            operation: 'image_attempt',
            source: standalone ? 'answer' : 'slide',
            outcome: 'started',
          },
          undefined,
          !!source,
        );
        const result: Awaited<ReturnType<GenerateImage>> = await (
          source
            ? generate(description, size, work.signal, source)
            : generate(description, size, work.signal)
        ).catch(() => ({
          kind: 'unknown' as const,
          imageIssue: work.signal.aborted ? ('cancelled' as const) : ('internal' as const),
        }));
        // Числовой итог относится к исходной попытке даже при отзыве рабочего материала.
        progress.observeResult(ordinal, result);
        work.observeMedia?.({
          operation: 'image_result',
          source: standalone ? 'answer' : 'slide',
          outcome:
            result.kind === 'ready' ? 'ready' : result.kind === 'rejected' ? 'failed' : 'unknown',
          ...(result.kind !== 'ready' && result.imageIssue && { imageIssue: result.imageIssue }),
          ...(result.kind !== 'ready' &&
            result.imageIssue === 'size' &&
            result.imageSize && { imageSize: result.imageSize }),
          ...(result.httpStatus !== undefined && { httpStatus: result.httpStatus }),
        });
        // При возможной обработке запись о расходе уже сохранена.
        if (!current()) return { kind: 'unavailable' } as const;
        if (result.kind === 'rejected') progress.rejected(ordinal);
        if (result.kind === 'ready') {
          progress.remember(ordinal, result.photo, result.inputTokens, result.outputTokens);
          if (standalone && current()) progress.archive(result.photo, !!source);
        }
        return result;
      },
    };
  };
}

export type ImageGeneration = ReturnType<typeof imageGeneration>;
