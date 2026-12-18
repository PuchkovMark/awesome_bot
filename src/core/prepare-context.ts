import type { SafeLogger } from '../logger/types';
import type { Storage } from '../storage/index';
import { createContextBuilder } from './context/index';
import type { ContextBuilderOptions } from './context/index';
import type { PhotoAccessState, PhotoPreparation } from './context/message-photo';
import { maxQuestionPhotos, type MessagePhotoPort } from '../contracts/message-image';
import type { ConnectionScope } from '../contracts/lifecycle';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { historySourcesVisible } from '../storage/history-retention-store';
import { readMessagePhotoMetadata } from '../storage/messages';
import { documentSources } from '../storage/document-sources';
import { recordingTranscripts } from '../storage/recording-transcripts';
import type { AttachmentDetailsLookup } from '../contracts/events';
/** Инфраструктурная композиция: полный Storage не передаётся сборщику. */
export function createContextPreparation(
  options: Omit<
    ContextBuilderOptions,
    'messages' | 'state' | 'preparePhoto' | 'attachmentDetails'
  > & {
    readonly attachmentDetails?: AttachmentDetailsLookup;
    readonly storage: Storage;
    readonly logger?: SafeLogger;
    readonly photo?: {
      readonly lookup: MessagePhotoPort;
      readonly disclosed: (scope: ConnectionScope, version: number | undefined) => boolean;
    };
  },
) {
  const photo = options.photo;
  const lifecycle = lifecycleBackend(options.storage);
  const lookup = options.attachmentDetails;
  const sources = documentSources(options.storage);
  const speech = recordingTranscripts(options.storage);
  const attachmentDetails: ContextBuilderOptions['attachmentDetails'] =
    lookup &&
    (async (work, question, source, signal) => {
      const scope = work.scope;
      // Проверка перед отправкой получает сигнал доставки. Аренда этапа подготовки
      // к тому времени уже завершена, а проверка подключения и журнала остаётся обязательной.
      const isCurrent = () =>
        !signal.aborted &&
        sources.visible(scope, [question.id, ...(source.id === question.id ? [] : [source.id])]);
      if (!isCurrent()) return;
      // Известные материалы имеют собственные проверку доступа, чтение и диагностику.
      // Для обычного фото или файла не делаем ещё один сетевой запрос.
      const known =
        (sources.photo(scope, source.id)?.refs.length ?? 0) +
        (sources.metadata(scope, source.id)?.refs.length ?? 0) +
        speech.get(scope, source.id).length;
      const other = (source.attachmentCount ?? 0) - known;
      if (other === 0) return [];
      const details = await lookup(scope.chatId, question, source, { signal, isCurrent });
      return isCurrent() && details?.length === other ? details : undefined;
    });
  const preparePhoto: ContextBuilderOptions['preparePhoto'] =
    photo &&
    (async (work, question, reply, signal): Promise<PhotoPreparation> => {
      const { scope, disclosureVersion } = work;
      const current = () => !signal.aborted && work.isCurrent();
      const [questionMetadata, replyMetadata] = lifecycle.transaction(scope, (db) => [
        readMessagePhotoMetadata(db, scope, question.id),
        reply && readMessagePhotoMetadata(db, scope, reply.id),
      ]);
      // Новые записи различают отсутствие фото и старый счётчик с неизвестным типом.
      const candidates = [
        { source: question, metadata: questionMetadata, knownPhoto: false },
        {
          source: reply,
          metadata: replyMetadata,
          knownPhoto: questionMetadata?.replyHasPhoto === true,
        },
      ];
      for (const { source, metadata, knownPhoto } of candidates) {
        if (!current()) return { kind: 'cancelled' };
        if (!source || (!metadata?.refs.length && (metadata || !source.attachmentCount))) {
          if (knownPhoto) return { kind: 'failed', reason: 'photo_unavailable' };
          continue;
        }
        const count = metadata?.refs.length ?? source.attachmentCount ?? 0;
        if (count > 1 && question.id !== work.messageId)
          return { kind: 'failed', reason: 'photo_unavailable' };
        if (metadata && count > maxQuestionPhotos)
          return { kind: 'failed', reason: 'photo_multiple' };
        const expected = count > 1 ? (metadata?.refs ?? []) : metadata?.refs[0];
        if (expected === null) return { kind: 'failed', reason: 'photo_unavailable' };
        const disclosed = () => photo.disclosed(scope, disclosureVersion);
        if ((expected || knownPhoto) && !disclosed())
          return { kind: 'failed', reason: 'photo_not_disclosed' };
        const found = await photo.lookup(scope, question, source, expected, {
          signal,
          isCurrent: current,
        });
        if (!current() || found.kind === 'question_unavailable') return { kind: 'cancelled' };
        if (found.kind === 'not_photo' && !knownPhoto) continue;
        if (found.kind !== 'found' && found.kind !== 'album')
          return {
            kind: 'failed',
            reason: found.kind === 'multiple_photos' ? 'photo_multiple' : 'photo_unavailable',
          };
        if (!disclosed()) return { kind: 'failed', reason: 'photo_not_disclosed' };

        let observed: PhotoAccessState = 'current';
        const status = (): PhotoAccessState => {
          try {
            return lifecycle.transaction(scope, (db) => {
              if (
                observed === 'question_unavailable' ||
                !historySourcesVisible(db, scope.chatId, [question.id])
              )
                return 'question_unavailable';
              if (!disclosed()) return 'photo_not_disclosed';
              return source.id === question.id ||
                historySourcesVisible(db, scope.chatId, [source.id])
                ? observed
                : 'photo_unavailable';
            });
          } catch {
            return 'question_unavailable';
          }
        };
        const single =
          status() === 'current' && found.kind === 'found' ? await found.download() : null;
        const album =
          status() === 'current' && found.kind === 'album' ? await found.download() : null;
        if (!current()) return { kind: 'cancelled' };
        const after = status();
        if (after === 'question_unavailable') return { kind: 'cancelled' };
        if (after !== 'current') return { kind: 'failed', reason: after };
        if (
          !single &&
          (!album?.some(Boolean) ||
            found.kind !== 'album' ||
            album.length !== found.references.length ||
            album.length < 2 ||
            album.length > maxQuestionPhotos)
        )
          return { kind: 'failed', reason: 'photo_unavailable' };
        const reference = found.kind === 'album' ? found.references : found.reference;
        return {
          kind: 'ready',
          ...(single ? { image: single } : { images: album! }),
          access: {
            sourceId: source.id,
            ...(album && { album: true as const }),
            status,
            async verify(signal, isCurrent) {
              const before = status();
              if (signal.aborted || !isCurrent()) return 'question_unavailable';
              if (before !== 'current') return before;
              const fresh = await photo.lookup(scope, question, source, reference, {
                signal,
                isCurrent,
              });
              if (signal.aborted || !isCurrent()) return 'question_unavailable';
              // Один и тот же идентификатор может остаться у уже закрытого вложения.
              if (
                fresh.kind !== found.kind ||
                (fresh.kind === 'album' && album?.some((file, i) => file && !fresh.available[i]))
              )
                observed = fresh.kind === 'question_unavailable' ? fresh.kind : 'photo_unavailable';
              return status();
            },
          },
        };
      }
      return { kind: 'none' };
    });
  return createContextBuilder({
    messages: options.storage.contextMessages,
    state: options.storage.contextState,
    config: options.config,
    ...(options.meter && { meter: options.meter }),
    capabilities: options.capabilities,
    ...(options.mediaHelp && { mediaHelp: options.mediaHelp }),
    sessionId: options.sessionId,
    ...(preparePhoto ? { preparePhoto } : {}),
    ...(options.forwardedMedia && { forwardedMedia: options.forwardedMedia }),
    ...(attachmentDetails && { attachmentDetails }),
    onStats: (stats) => {
      options.logger?.event({ event: 'context_stats', window: 'run', ...stats }, 'info');
      options.onStats?.(stats);
    },
    ...(options.now ? { now: options.now } : {}),
    ...(options.summaries ? { summaries: options.summaries } : {}),
    ...(options.passport ? { passport: options.passport } : {}),
    ...(options.participantCards ? { participantCards: options.participantCards } : {}),
    ...(options.addressForm ? { addressForm: options.addressForm } : {}),
  });
}
