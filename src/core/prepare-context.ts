import type { SafeLogger } from '../logger/types';
import type { Storage } from '../storage/index';
import { createContextBuilder } from './context/index';
import type { ContextBuilderOptions } from './context/index';
import type { PhotoAccessState, PhotoPreparation } from './context/message-photo';
import type { MessagePhotoPort } from '../contracts/message-image';
import type { ConnectionScope } from '../contracts/lifecycle';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { historySourcesVisible } from '../storage/history-retention-store';
import { readMessagePhotoMetadata } from '../storage/messages';
/** Инфраструктурная композиция: полный Storage не передаётся сборщику. */
export function createContextPreparation(
  options: Omit<ContextBuilderOptions, 'messages' | 'state' | 'preparePhoto'> & {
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
        if (!source || (!metadata?.refs.length && (metadata || source.attachmentCount !== 1))) {
          if (knownPhoto) return { kind: 'failed', reason: 'photo_unavailable' };
          continue;
        }
        if ((metadata?.refs.length ?? 0) > 1) return { kind: 'failed', reason: 'photo_multiple' };
        const expected = metadata?.refs[0];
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
        if (found.kind !== 'found')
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
        const image = status() === 'current' ? await found.download() : null;
        if (!current()) return { kind: 'cancelled' };
        const after = status();
        if (after === 'question_unavailable') return { kind: 'cancelled' };
        if (after !== 'current') return { kind: 'failed', reason: after };
        if (!image) return { kind: 'failed', reason: 'photo_unavailable' };
        const reference = found.reference;
        return {
          kind: 'ready',
          image,
          access: {
            sourceId: source.id,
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
              if (fresh.kind !== 'found')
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
