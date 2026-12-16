import { visibleSelectionLinks } from '../selection';
import { shortCardReply } from '../../storage/reply-cards';
import { recordOrdinaryReply } from '../../storage/ordinary-replies';
import { publishAction, type ActionSender } from './action-publication';
import { receiptEffects, receiptMeasurement } from './publication-receipt';
import { reviewReply, reviewCurrent } from '../../storage/reply-freshness';
import { confirmMediaAssets } from '../../storage/media-activity-store';
import { recordResearchPending } from '../../storage/search-research-store';
import type {
  AddressPreferenceReference,
  ConnectionScope,
  PublishedPart,
} from '../../contracts/index';
import { participantRegistryStore } from '../../storage/participant-registry';
import { personalDataStore } from '../../storage/personal-data-store';
import { isRateLimitedNotice } from '../../storage/notice-types';
import type { Storage } from '../../storage/index';
import type {
  FloodNotice,
  ResponsePublication,
  ResponsePublicationAdmission,
  ResponsePublicationBudget,
  RouteMetadata,
} from '../../storage/queue-types';
import type { QueueCompletion, QueueSettlement } from '../chat-queue/types';
import type { NoticeReceipt, NoticePermit } from '../../storage/notice-types';
import type { TracePublication } from '../../storage/trace-types';
import { traceBackend } from '../../storage/trace-store';
import { confirmChoice } from '../../storage/group-choices';
import { confirmTopicDelivery } from '../../storage/conversation-topics';
import { imageGenerationStore } from '../../storage/image-generation-store';
import { documentRequestStore } from '../../storage/document-request-store';
import { recordDocumentOutput, recordDocumentPrompt } from '../../storage/document-sources';
import { recapRequestStore } from '../../storage/recap-request-store';
import { confirmRecapReply } from '../../storage/recap-clarifications';
import { noticeBackend } from '../../storage/notice-store';
import { lifecycleBackend } from '../../storage/lifecycle-store';
import {
  beginMeasuredPublication,
  chatRequestMetricsStore,
  confirmMeasuredPart,
  finishMeasuredPublication,
  type DeliveryOutcome,
} from '../../storage/chat-request-metrics-store';
import { noticeInterval } from './notice-config';
import { publicationDecision, publicationRow, noticeTemplate } from './publication';
import { voiceSourceUnavailable } from '../chat-queue/voice';
import { disclosesAuthorLabel } from './author-label-disclosure';
import {
  pendingPhotoAnswer,
  recordProductSelection,
  recordWebSources,
  webPhotoPublication,
} from '../../storage/web-answer-sources';
import { recordShownSelection } from '../../storage/shown-selections';
import type { FoundPhotoPublication } from '../../contracts/presentation-image';
export interface PublicationGuard {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly allow: () => Promise<boolean>;
}
export interface PublicationRequest extends PublicationGuard {
  readonly scope: ConnectionScope;
  readonly kind: 'answer' | 'notice';
  readonly text: string;
  readonly replyToMessageId?: string;
  readonly mention?: import('../../contracts/adapter').ParticipantMention;
  readonly replyAuthor?: import('../../contracts/index').UserId;
  readonly beforeSend?: () => boolean;
  readonly generatedPhoto?: import('../../contracts/image-generation').GeneratedPhotoPublication;
  readonly foundPhotos?: FoundPhotoPublication;
  readonly document?: import('../../contracts/message-document').DocumentPublication;
  readonly voice?: import('../../contracts/voice-message').VoicePublication;
  readonly recapPart?: (
    ordinal: number,
    text: string,
  ) => import('../../contracts/index').PublicationPartState;
  readonly confirmPart: (part: PublishedPart, last?: true, ordinal?: number) => void;
}
export type PublicationResult =
  | { readonly kind: 'delivered'; readonly receipt: NoticeReceipt }
  | { readonly kind: 'delivered'; readonly confirmedParts: number }
  | {
      readonly kind: 'failed' | 'unknown';
      readonly confirmedParts?: number;
      readonly recipientUnavailable?: true;
    };
export interface PublicationPort {
  canReply(
    scope: ConnectionScope,
    signal: AbortSignal,
    sourceId?: string,
    guard?: PublicationGuard,
    author?: import('../../contracts/index').UserId,
  ): Promise<boolean>;
  mentionPresent?(
    scope: ConnectionScope,
    user: import('../../contracts/index').UserId,
    signal: AbortSignal,
  ): Promise<boolean>;
  publish(input: PublicationRequest): Promise<PublicationResult>;
}
type PublicationFailure =
  'publication_failed' | 'journal_failed' | 'trace_write_failed' | 'partial_delivery';
async function bounded<T>(signal: AbortSignal, promise: Promise<T>): Promise<T | null> {
  if (signal.aborted) {
    void promise.catch(() => {});
    return null;
  }
  let abort: () => void = () => {};
  const interrupted = new Promise<null>((resolve) => {
    abort = () => resolve(null);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([promise, interrupted]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
export function createPublicationService(options: {
  readonly storage: Storage;
  readonly port?: PublicationPort;
  readonly actions?: ActionSender;
  readonly noticeIntervalMs?: number;
  readonly queueFullTimeoutMs?: number;
  readonly onFailure?: (code: PublicationFailure) => void;
  readonly disclosureCurrent?: (work: QueueSettlement) => boolean;
  readonly addressCurrent?: (
    scope: ConnectionScope,
    reference: AddressPreferenceReference,
  ) => boolean;
  readonly responseBudget?: () => ResponsePublicationBudget | undefined;
}) {
  const fullTimeout = noticeInterval(options.queueFullTimeoutMs ?? 10000);
  if (fullTimeout > 2147483647) throw new TypeError('Router: invalid_configuration');
  const interval = noticeInterval(options.noticeIntervalMs),
    notices = noticeBackend(options.storage),
    traces = traceBackend(options.storage);
  const lifecycle = lifecycleBackend(options.storage);
  const participants = participantRegistryStore(options.storage);
  const measurements = chatRequestMetricsStore(options.storage);
  const counters = {
    publication_failed: 0,
    journal_failed: 0,
    trace_write_failed: 0,
    partial_delivery: 0,
  };
  const report = (code: keyof typeof counters) => {
    counters[code] = Math.min(Number.MAX_SAFE_INTEGER, counters[code] + 1);
    try {
      options.onFailure?.(code);
    } catch {
      /* Диагностика не меняет исход. */
    }
  };
  const active = new Set<number>();
  async function publish(
    work: QueueSettlement,
    outcome: unknown,
    details: {
      readonly requireReply?: boolean;
      readonly reviewableReply?: true;
      readonly actionAnswer?: QueueCompletion['actionAnswer'];
      readonly recipient?: QueueCompletion['recipient'];
      readonly topicReceipt?: QueueCompletion['topicReceipt'];
      readonly durableRecap?: true;
      readonly durableDocument?: true;
      readonly document?: QueueCompletion['document'];
      readonly documentPrompt?: QueueCompletion['documentPrompt'];
      readonly generatedPhoto?: QueueCompletion['generatedPhoto'];
      readonly foundPhotos?: QueueCompletion['foundPhotos'];
      readonly localMeme?: true;
      readonly webSources?: QueueCompletion['webSources'];
      readonly webSelection?: QueueCompletion['webSelection'];
      readonly webProducts?: QueueCompletion['webProducts'];
      readonly researchPending?: QueueCompletion['researchPending'];
      readonly recapReply?: QueueCompletion['recapReply'];
      readonly recapSources?: QueueCompletion['recapSources'];
      readonly subjectIds?: readonly import('../../contracts/index').UserId[];
      readonly withoutJob?: boolean;
      readonly queueFull?: true;
      readonly flood?: FloodNotice;
      readonly authorLabels?: readonly string[];
      readonly addressPreference?: AddressPreferenceReference;
      readonly participantCards?: QueueCompletion['participantCards'];
      readonly passportCurrent?: QueueCompletion['passportCurrent'];
      readonly toolSourceIds?: readonly number[];
      readonly toolResultsCurrent?: QueueCompletion['toolResultsCurrent'];
      readonly verifyToolSources?: QueueCompletion['verifyToolSources'];
      readonly contextRecovery?: true;
      readonly photoAccess?: QueueCompletion['photoAccess'];
      readonly voiceAccess?: QueueCompletion['voiceAccess'];
    } = {},
  ): Promise<string> {
    const {
      withoutJob = false,
      flood,
      authorLabels = [],
      addressPreference,
      participantCards,
      passportCurrent,
      toolResultsCurrent,
      recapSources,
      photoAccess,
      voiceAccess,
    } = details;
    const jobId = work.jobId;
    if (!withoutJob && (jobId === undefined || active.has(jobId))) return 'silence';
    if (jobId !== undefined) active.add(jobId);
    let permit: NoticePermit | undefined,
      traceFailed = false;
    let scope = work.scope,
      closed = false;
    let budget: ResponsePublicationBudget | undefined,
      meter: ResponsePublication | undefined,
      started = false;
    let measuredJob: number | undefined;
    let measurementStarted = false;
    let deliveryOutcome: DeliveryOutcome | undefined;
    function measureStart(db: Parameters<typeof beginMeasuredPublication>[0]) {
      if (measuredJob === undefined || measurementStarted) return;
      beginMeasuredPublication(db, scope, measuredJob);
      measurementStarted = true;
      deliveryOutcome ??= 'unknown';
    }
    let addressing: TracePublication['addressing'];
    let preferenceDenied = false;
    let contextDenied = false;
    let meteredOutcome: import('../../storage/response-rate-store').ResponseRateOutcome = 'unknown';
    const denial: { reason?: Extract<ResponsePublicationAdmission, { allowed: false }>['reason'] } =
      {};
    const rowId = publicationRow(work.route, outcome);
    const fixedContextNotice = rowId === 'context_limit' && !photoAccess && !voiceAccess;
    let reviewResult: import('../../contracts/reply-diagnostics').ReplyDiagnostics['review'];
    let confirmedParts = 0,
      topicConfirmed = false;
    const save = (pub: TracePublication, mediaFailed = false): boolean => {
      if (addressing) pub = { ...pub, addressing };
      if (withoutJob) return true;
      if (jobId === undefined) return false;
      const deliveryMedia: import('../../contracts/media-activity').MediaActivity[] = [];
      if (
        addressing !== 'clarification' &&
        (mediaFailed ||
          pub.status === 'delivered' ||
          pub.status === 'failed' ||
          pub.status === 'unknown')
      ) {
        const result = mediaFailed
          ? 'failed'
          : pub.status === 'delivered'
            ? 'ok'
            : pub.status === 'unknown'
              ? 'unknown'
              : 'failed';
        if (details.generatedPhoto)
          deliveryMedia.push({
            operation: 'delivered_photo',
            source: 'generated',
            outcome: result,
          });
        if (details.foundPhotos?.length || details.document?.replyPhoto)
          deliveryMedia.push({
            operation: 'delivered_photo',
            source: details.localMeme ? 'generated' : 'internet',
            outcome: result,
          });
        if (details.document?.files.some((item) => item.file.name === 'presentation.pptx')) {
          const origins = new Set(
            traces
              .get(scope, jobId)
              ?.payload.media?.filter((m) => m.operation === 'image_used')
              .map((m) => m.source),
          );
          for (const source of origins)
            if (source)
              deliveryMedia.push({ operation: 'delivered_slide', source, outcome: result });
        }
      }
      // Ревизия запрещает отправку. Итог допуска относится к тому же поколению.
      let traceScope: ConnectionScope;
      try {
        traceScope = lifecycle.current(scope.chatId);
        if (traceScope.generation !== scope.generation) return false;
      } catch {
        return false;
      }
      try {
        if (
          traces.publication(traceScope, jobId, pub, false, deliveryMedia, {
            parts: confirmedParts,
            topicConfirmed,
            ...(reviewResult && { review: reviewResult }),
          })
        )
          return true;
      } catch {
        /* Попытка минимальной формы ниже. */
      }
      traces.report('full_write_failed');
      try {
        if (traces.publication(traceScope, jobId, pub, true)) {
          traces.report('minimal_saved');
          return true;
        }
      } catch {
        /* Текст ошибки не читается. */
      }
      if (!traceFailed) {
        traceFailed = true;
        traces.report('trace_write_failed');
        report('trace_write_failed');
      }
      return false;
    };
    const suppressed = (reason: TracePublication['reason']) => {
      if (
        reason === 'tool_source_unavailable' &&
        details.contextRecovery &&
        !started &&
        !measurementStarted &&
        save({ rowId, tableVersion: 1, reaction: 'silence', status: 'pending_checks', reason })
      )
        return 'context_notice_required';
      if (
        reason === 'guard' &&
        voiceAccess?.status() === 'source_unavailable' &&
        !started &&
        !measurementStarted
      ) {
        if (
          save({
            rowId,
            tableVersion: 1,
            reaction: 'silence',
            status: 'pending_checks',
            reason: 'none',
          })
        )
          return 'voice_source_unavailable';
      }
      if (reason === 'guard' && photoAccess && !measurementStarted && !started) {
        const photoStatus = photoAccess.status();
        if (photoStatus === 'photo_unavailable' || photoStatus === 'photo_not_disclosed') {
          if (
            save({
              rowId,
              tableVersion: 1,
              reaction: 'silence',
              status: 'pending_checks',
              reason: 'none',
            })
          )
            return photoStatus;
        }
      }
      save({ rowId, tableVersion: 1, reaction: 'silence', status: 'suppressed', reason });
      return 'silence';
    };
    try {
      if (!withoutJob) {
        const row = traces.get(work.scope, jobId);
        if (!row || row.finishedAt === null || row.payload.publication.status !== 'pending_checks')
          return 'silence';
      }
      const route = work.route;
      if (!route || work.signal.aborted || !work.isCurrent()) return suppressed('guard');
      if (!options.port) return suppressed('no_port');
      budget = route.isGroupChat ? options.responseBudget?.() : undefined;
      if (route.kind === 'initiative' && !budget?.confirmInitiative) return suppressed('guard');
      if (flood && !budget) return suppressed('guard');
      scope = lifecycle.transaction(work.scope, () => lifecycle.current(work.scope.chatId, true));
      const addressCurrent = () => {
        if (!addressPreference || fixedContextNotice) return true;
        try {
          const current = lifecycle.current(scope.chatId);
          return (
            current.generation === scope.generation &&
            options.addressCurrent?.(current, addressPreference) === true
          );
        } catch {
          return false;
        }
      };
      const contextCurrent = () => {
        if (fixedContextNotice) return true;
        try {
          return (
            (!photoAccess || photoAccess.status() === 'current') &&
            (!voiceAccess || voiceAccess.status() === 'current') &&
            (participantCards?.current() ?? true) &&
            (toolResultsCurrent?.() ?? true) &&
            (recapSources?.current() ?? true) &&
            (passportCurrent?.() ?? true)
          );
        } catch {
          return false;
        }
      };
      const guardReason = (): TracePublication['reason'] => {
        if (!addressCurrent()) return 'address_preference_changed';
        if (details.contextRecovery && !contextCurrent() && isCurrent())
          return 'tool_source_unavailable';
        return 'guard';
      };
      function isCurrent(): boolean {
        if (closed || work.signal.aborted || !work.isCurrent()) return false;
        try {
          lifecycle.revision(scope);
          return (
            ((!withoutJob && !fixedContextNotice && !details.recipient) ||
              notices.sourceVisible(scope, work.messageId)) &&
            (options.disclosureCurrent?.(work) ?? true)
          );
        } catch {
          return false;
        }
      }
      const readyToSend = () => isCurrent() && addressCurrent() && contextCurrent();
      const settings = await options.storage.chats.get(scope);
      if (!settings || !readyToSend()) return suppressed(guardReason());
      let decision = publicationDecision(route, settings, outcome);
      const action = decision.kind === 'answer' ? details.actionAnswer : undefined;
      if (
        action &&
        (decision.kind !== 'answer' ||
          action.text !== decision.text ||
          !route.isGroupChat ||
          details.recipient ||
          details.document ||
          details.generatedPhoto ||
          details.foundPhotos ||
          voiceAccess ||
          (action.request && !options.actions))
      )
        return suppressed('guard');
      if (decision.kind === 'silence')
        return suppressed(fixedContextNotice ? 'response_mode' : 'none');
      if (
        decision.kind === 'answer' &&
        details.verifyToolSources &&
        !(await details.verifyToolSources(work.signal).catch(() => false))
      ) {
        if (readyToSend()) return 'document_source_unavailable';
        return suppressed('tool_source_unavailable');
      }
      if (!readyToSend()) return suppressed(guardReason());
      const guard: PublicationGuard = {
        signal: work.signal,
        isCurrent,
        async allow() {
          if (!isCurrent() || !contextCurrent()) return false;
          const latest = await options.storage.chats.get(scope);
          return (
            !!latest &&
            isCurrent() &&
            contextCurrent() &&
            publicationDecision(
              route,
              latest,
              traceFailed ? { kind: 'trace_write_failed' } : outcome,
            ).kind === decision.kind
          );
        },
      };
      const source = await options.storage.messages.get(scope, work.messageId);
      if (!source || !readyToSend()) return suppressed(guardReason());
      if (
        decision.kind === 'answer' &&
        disclosesAuthorLabel(decision.text, source.text, authorLabels)
      )
        return suppressed('author_label_disclosure');
      const reply = await bounded(
        work.signal,
        options.port.canReply(scope, work.signal, source.messageId, guard),
      );
      if (!readyToSend()) return suppressed(guardReason());
      const current = await options.storage.chats.get(scope);
      if (
        !current ||
        publicationDecision(route, current, outcome).kind !== decision.kind ||
        !readyToSend()
      )
        return suppressed(guardReason());
      // Проверка после await защищает и от второго экземпляра сервиса в одном процессе.
      if (!withoutJob && traces.get(scope, jobId)?.payload.publication.status !== 'pending_checks')
        return 'silence';
      if (
        (decision.kind === 'notice' ||
          details.requireReply ||
          action ||
          details.durableRecap ||
          details.document ||
          details.generatedPhoto ||
          details.foundPhotos ||
          voiceAccess) &&
        reply !== true
      )
        return suppressed('no_reply');
      if (decision.kind === 'notice' && (!budget || !isRateLimitedNotice(decision.template))) {
        permit =
          notices.reserve(
            scope,
            work.messageId,
            route,
            interval,
            Date.now(),
            decision.template ?? 'generic',
            details.queueFull,
          ) ?? undefined;
        if (!permit) return suppressed('notice_period');
      }
      const saved = save({
        rowId,
        tableVersion: 1,
        reaction: decision.kind,
        status: 'allowed',
        reason: 'none',
      });
      if (!saved) {
        if (route.kind === 'initiative') return 'silence';
        decision = publicationDecision(route, current, { kind: 'trace_write_failed' });
        if (decision.kind !== 'notice' || reply !== true) return 'silence';
        if (permit) notices.retarget(permit);
        else
          permit =
            notices.reserve(scope, work.messageId, route, interval, Date.now(), 'generic') ??
            undefined;
        if (!permit) return 'silence';
      }
      if (photoAccess && (await photoAccess.verify(work.signal, isCurrent)) !== 'current')
        return suppressed('guard');
      if (!(await guard.allow()) || !readyToSend()) return suppressed(guardReason());
      if (!withoutJob && decision.kind === 'answer') measuredJob = jobId;
      const notice =
        decision.kind === 'notice' && isRateLimitedNotice(decision.template)
          ? { kind: decision.template, interval }
          : undefined;
      if (budget && (decision.kind === 'answer' || notice)) {
        meter = {
          scope,
          messageId: work.messageId,
          key: flood ? `flood:${flood.messageId}` : `job:${jobId}`,
          route,
          ...(notice ? { notice } : {}),
          ...(flood ? { flood } : {}),
        };
      }
      let review: ReturnType<typeof reviewReply> = null;
      let targetCurrent = () => true;
      let recipientLost = false;
      const beforeSend = () => {
        if (
          !started &&
          review &&
          !lifecycle.transaction(scope, (db) => reviewCurrent(db, scope, work.messageId, review!))
        ) {
          reviewResult = 'held';
          return false;
        }
        if (!targetCurrent()) {
          recipientLost = true;
          return false;
        }
        if (!isCurrent()) return false;
        if (!contextCurrent()) {
          contextDenied = true;
          return false;
        }
        if (!addressCurrent()) {
          preferenceDenied = true;
          return false;
        }
        if (budget && meter && started) {
          if (route.kind === 'initiative') budget.repeatInitiative?.(meter);
          return !flood || budget.currentFlood(meter);
        }
        if (budget && meter) {
          const admission = budget.start(meter, isCurrent);
          if (!admission.allowed) {
            denial.reason = admission.reason;
            return false;
          }
          permit = admission.permit;
          started = true;
        }
        if (measuredJob !== undefined && !measurementStarted)
          lifecycle.transaction(scope, measureStart);
        return true;
      };
      const voice = decision.kind === 'answer' ? voiceAccess : undefined;
      if (voice && (await voice.verify(work.signal, isCurrent)) !== 'current')
        return suppressed('guard');
      let text =
        decision.kind === 'notice'
          ? noticeTemplate(traceFailed ? 'generic' : (decision.template ?? 'generic'))
          : decision.text;
      if (decision.kind === 'answer' && work.followupQuestionId) {
        const selected = () =>
          lifecycle.transaction(scope, (db) =>
            shortCardReply(
              db,
              scope,
              source.userId,
              work.followupQuestionId!,
              work.messageId,
              source.text,
            ),
          );
        const answer = selected();
        if (answer === null) return suppressed('guard');
        if (answer !== undefined) {
          text = answer;
          targetCurrent = () => selected() === answer;
        }
      }
      let replyToMessageId = reply === true ? source.messageId : undefined;
      const target =
        decision.kind === 'answer' && route.isGroupChat ? details.recipient : undefined;
      let replyAuthor: import('../../contracts/index').UserId | undefined;
      let mention: PublicationRequest['mention'];
      const selectTarget = async (fallback: boolean) => {
        if (!target) return true;
        replyAuthor = undefined;
        mention = undefined;
        targetCurrent = () => true;
        replyToMessageId = source.messageId;
        if (!reply || !source.messageId || !options.port || !readyToSend()) return false;
        const member = () =>
          participants
            .publicMembers(scope, work.messageId)
            .rows.find((p) => p.user === target.user && p.status === 'present');
        if (!fallback && target.kind === 'message') {
          if (target.id > work.messageId) return false;
          const row = await options.storage.contextMessages.get(scope, target.id);
          if (
            row?.userId === target.user &&
            row.messageId === target.messageId &&
            (await bounded(
              work.signal,
              options.port.canReply(scope, work.signal, target.messageId, guard, target.user),
            ))
          ) {
            replyToMessageId = target.messageId;
            replyAuthor = target.user;
            addressing = 'reply';
            targetCurrent = () => participants.sourcesVisible(scope, [target.id]);
          }
        }
        if (!replyAuthor) {
          const currentMember = member();
          // При исчезновении реплики безопасно передать текст, дословно заданный автором.
          const independent = target.kind === 'participant' || source.text.includes(text);
          if (
            independent &&
            !(fallback && target.kind === 'participant') &&
            (target.kind === 'participant' || target.allowMention) &&
            currentMember &&
            (await bounded(
              work.signal,
              options.port.mentionPresent?.(scope, target.user, work.signal) ??
                Promise.resolve(false),
            ))
          ) {
            mention = { user: target.user, name: currentMember.name ?? 'Участник' };
            targetCurrent = () => {
              const fresh = member();
              return (
                fresh?.participationRevision === currentMember.participationRevision &&
                fresh.name === currentMember.name
              );
            };
            addressing = target.kind === 'message' ? 'fallback_mention' : 'mention';
            replyToMessageId = undefined;
          } else {
            if (route.kind === 'initiative') return false;
            text =
              'Не удалось подтвердить адресата для этого ответа. Укажи участника или ответь на его доступное сообщение.';
            addressing = 'clarification';
          }
        }
        return readyToSend() && targetCurrent();
      };
      if (!(await selectTarget(false))) return suppressed('no_reply');
      if (
        decision.kind === 'answer' &&
        route.isGroupChat &&
        route.kind !== 'initiative' &&
        jobId !== undefined &&
        !details.durableRecap &&
        !details.document &&
        !details.generatedPhoto &&
        !details.foundPhotos &&
        !voice &&
        !photoAccess &&
        !details.topicReceipt &&
        !details.recapReply &&
        !details.documentPrompt &&
        !details.withoutJob &&
        details.reviewableReply
      ) {
        // Только обычный ответ. Анкета и результаты действий сохраняют собственное подтверждение.
        review = lifecycle.transaction(scope, (db) =>
          reviewReply(db, scope, jobId, work.messageId, Date.now()),
        );
        reviewResult = review ? 'kept' : 'held';
        if (!review) return suppressed('guard');
        if (review.row) {
          if (replyToMessageId !== source.messageId || mention || addressing === 'clarification')
            return suppressed('guard');
          text = review.row.answer;
          reviewResult = text.endsWith('?') ? 'clarified' : 'changed';
        }
      }
      const replyFields = () => (replyToMessageId === undefined ? {} : { replyToMessageId });
      const progress =
        decision.kind === 'answer' && details.durableRecap && jobId !== undefined
          ? recapRequestStore(options.storage, scope, jobId)
          : undefined;
      const generatedPhoto = decision.kind === 'answer' ? details.generatedPhoto : undefined;
      const foundPhotos =
        decision.kind === 'answer' && details.foundPhotos?.length && jobId !== undefined
          ? {
              ...webPhotoPublication(options.storage, scope, jobId, details.foundPhotos),
              ...(details.localMeme && { imageOnly: true as const }),
            }
          : undefined;
      if (
        foundPhotos &&
        jobId !== undefined &&
        !details.recipient &&
        !details.photoAccess &&
        !details.document &&
        !details.participantCards &&
        !details.passportCurrent &&
        !details.subjectIds?.length &&
        !details.topicReceipt
      ) {
        const persona = await options.storage.contextState.persona(scope);
        if (!readyToSend()) return suppressed(guardReason());
        const ids = traces.get(scope, jobId)?.payload.context?.messageIds ?? [];
        pendingPhotoAnswer(options.storage, scope, jobId).stage(
          {
            text,
            photos: foundPhotos.photos,
            ...(details.localMeme && { localMeme: true }),
            urls: details.webSources ?? [],
            persona: JSON.stringify(persona?.ref ?? null),
          },
          [work.messageId, ...ids, ...(details.toolSourceIds ?? [])],
        );
      }
      const imageProgress =
        generatedPhoto && jobId !== undefined
          ? imageGenerationStore(options.storage, scope, jobId)
          : undefined;
      imageProgress?.rememberCaption(text);
      const document = decision.kind === 'answer' ? details.document : undefined;
      const documentProgress =
        decision.kind === 'answer' && details.durableDocument && jobId !== undefined
          ? documentRequestStore(options.storage, scope, jobId)
          : undefined;
      const parts = new Set<string>();
      let actionFallback = false;
      let deliveredText = '';
      let journalFailed = false,
        accepting = true;
      const confirmPart = (part: PublishedPart, last?: true, ordinal?: number): void => {
        if (!accepting || !isCurrent() || journalFailed)
          throw new Error('Publication: confirmation no longer current');
        try {
          const { messageId, userId, authorName, timestamp } = part;
          const receipt = { messageId, userId, authorName, timestamp };
          if (meter && !started) throw new Error('Publication: missing send admission');
          const effects = receiptEffects({
            part,
            previous: parts,
            last: last === true,
            expectedReply: replyToMessageId,
            text,
            kind: decision.kind,
            clarification: addressing === 'clarification',
            group: route.isGroupChat,
            media: !!(generatedPhoto || foundPhotos || document),
            voice: !!voice,
            topicText: details.topicReceipt ? deliveredText : undefined,
          });
          if (!effects.replyValid) throw new Error('Publication: invalid reply');
          lifecycle.transaction(scope, (db) => {
            const newlyConfirmed =
              ordinal === undefined || !progress || progress.confirm(ordinal, messageId);
            if (permit) {
              if (!effects.noticeValid) throw new Error('Publication: invalid notice');
              notices.confirm(scope, permit, receipt, part.text, isCurrent);
            } else if (route.kind === 'initiative') {
              if (!meter || !budget?.confirmInitiative)
                throw new Error('Publication: missing initiative admission');
              budget.confirmInitiative(meter, receipt, part.text, part.replyToMessageId, isCurrent);
            } else {
              notices.recordAnswer(
                scope,
                receipt,
                part.text,
                part.replyToMessageId,
                isCurrent,
                document
                  ? document.files.length + Number(!!document.replyPhoto)
                  : (!actionFallback && action?.request?.attachments?.length) ||
                      foundPhotos?.photos.length ||
                      (voice ||
                      generatedPhoto ||
                      (!actionFallback && action?.request?.kind === 'sticker')
                        ? 1
                        : undefined),
              );
              if (
                review &&
                !action &&
                !work.followupQuestionId &&
                !permit &&
                !target &&
                !details.participantCards &&
                options.actions?.author === userId &&
                !parts.size &&
                effects.freshLast &&
                part.text === text &&
                part.replyToMessageId === source.messageId
              )
                recordOrdinaryReply(db, scope, messageId, userId);
              if (effects.web && details.webSources?.length)
                recordWebSources(db, scope, messageId, work.messageId, details.webSources);
              if (effects.choice && !action)
                confirmChoice(db, scope, work.messageId, messageId, Date.now());
              voice?.confirm(messageId);
              if (jobId !== undefined && effects.assets)
                confirmMediaAssets(db, scope, jobId, Date.now(), {
                  generated: !!generatedPhoto,
                  found: foundPhotos?.photos.length ?? 0,
                  slides: !!document,
                  replyPhoto: !!document?.replyPhoto,
                });
              if (part.documents) recordDocumentOutput(db, scope, messageId, part.documents);
              if (details.documentPrompt && effects.documentPrompt)
                recordDocumentPrompt(db, scope, messageId, details.documentPrompt);
            }
            if (!permit) {
              const ids =
                (!withoutJob && traces.get(scope, jobId)?.payload.context?.messageIds) || [];
              personalDataStore(options.storage).recordAnswerSources(
                db,
                scope,
                messageId,
                [
                  ...new Set([
                    work.messageId,
                    ...(review?.row ? [review.row.id] : []),
                    ...(target?.kind === 'message' && replyAuthor ? [target.id] : []),
                    ...ids,
                    ...(decision.kind === 'answer' ? (details.toolSourceIds ?? []) : []),
                    ...(decision.kind === 'answer' ? (recapSources?.sourceIds ?? []) : []),
                    ...(decision.kind === 'answer' ? (participantCards?.sourceIds ?? []) : []),
                  ]),
                ],
                decision.kind === 'answer'
                  ? [
                      ...new Set([
                        ...(details.subjectIds ?? []),
                        ...(target ? [target.user] : []),
                        ...(addressPreference ? [addressPreference.userId] : []),
                      ]),
                    ]
                  : undefined,
              );
            }
            if (effects.web && newlyConfirmed && details.webSelection) {
              const visible = visibleSelectionLinks(part.text);
              const delivered = details.webSelection.filter(
                (it) => it.url && visible.get(it.url) === it.position,
              );
              if (delivered.length)
                recordShownSelection(db, scope, messageId, work.messageId, delivered);
            }
            if (
              action &&
              !actionFallback &&
              effects.freshLast &&
              part.text === action.text &&
              part.replyToMessageId === replyToMessageId &&
              !parts.size
            )
              action.confirmed?.(db, messageId, 1);
            if (
              actionFallback &&
              action?.fallbackConfirmed &&
              effects.freshLast &&
              !parts.size &&
              part.text === action.fallback &&
              part.replyToMessageId === replyToMessageId
            )
              action.fallbackConfirmed(db, messageId);
            if (effects.web && effects.freshLast && details.webProducts)
              recordProductSelection(db, scope, messageId, work.messageId, details.webProducts);
            if (effects.web && effects.freshLast && details.researchPending)
              recordResearchPending(db, scope, messageId, work.messageId);
            if (details.topicReceipt && effects.completeTopic && contextCurrent())
              topicConfirmed =
                confirmTopicDelivery(db, scope, details.topicReceipt, [...parts, messageId]) ===
                true;
            if (
              details.recapReply &&
              (details.recapReply.known ? effects.knownRecap : effects.recap)
            )
              confirmRecapReply(db, scope, work.messageId, messageId, details.recapReply);
            if (last && progress) progress.clear();
            if (last && documentProgress) documentProgress.clear();
            if (last && imageProgress) imageProgress.clear();
            const measured = receiptMeasurement(newlyConfirmed, effects.freshLast);
            if (measured !== 'skip' && measuredJob !== undefined) {
              measureStart(db);
              confirmMeasuredPart(db, scope, measuredJob, measured === 'complete');
            }
          });
          deliveredText = effects.topicText ?? deliveredText;
          parts.add(messageId);
          confirmedParts = parts.size;
        } catch {
          topicConfirmed = false;
          journalFailed = true;
          throw new Error('Publication: confirmation journal failed');
        }
      };
      let result: PublicationResult | null = null;
      try {
        const port = options.port;
        const kind = decision.kind;
        const dispatch = () => {
          const request: PublicationRequest = {
            scope,
            kind,
            text,
            ...replyFields(),
            ...(replyAuthor && { replyAuthor }),
            ...(mention && { mention }),
            ...guard,
            ...(voice && { voice: voice.publication }),
            ...(document && { document }),
            ...(generatedPhoto && { generatedPhoto }),
            ...(foundPhotos && addressing !== 'clarification' && { foundPhotos }),
            ...(target ||
            meter ||
            measuredJob !== undefined ||
            addressPreference ||
            participantCards ||
            toolResultsCurrent ||
            recapSources ||
            passportCurrent
              ? { beforeSend }
              : {}),
            ...(progress && { recapPart: progress.part }),
            confirmPart,
          };
          if (!action?.request || !options.actions)
            return bounded(work.signal, port.publish(request));
          return bounded(
            work.signal,
            publishAction(
              options.actions,
              action,
              request,
              (fn) => lifecycle.transaction(scope, fn),
              (messageId, version) => {
                lifecycle.transaction(scope, (db) => {
                  action.confirmed?.(db, messageId, version);
                  if (measuredJob !== undefined) {
                    measureStart(db);
                    confirmMeasuredPart(db, scope, measuredJob, true);
                  }
                });
                parts.add(messageId);
                confirmedParts = 1;
              },
              async (fallback) => {
                actionFallback = true;
                text = fallback;
                return port.publish({ ...request, text });
              },
            ),
          );
        };
        result = await dispatch();
        if (
          target &&
          result?.kind === 'failed' &&
          !parts.size &&
          result.confirmedParts === 0 &&
          !started &&
          !measurementStarted &&
          (recipientLost || result.recipientUnavailable) &&
          readyToSend()
        ) {
          recipientLost = false;
          if (
            !(await bounded(
              work.signal,
              port.canReply(scope, work.signal, source.messageId, guard),
            )) ||
            !(await selectTarget(true)) ||
            !(await guard.allow())
          )
            return suppressed('no_reply');
          result = await dispatch();
        }
        if (result?.kind === 'delivered' && 'receipt' in result) {
          if (parts.size === 0) confirmPart({ ...result.receipt, text, ...replyFields() }, true);
          else result = null;
        } else if (
          result?.kind === 'delivered' &&
          (result.confirmedParts !== parts.size || parts.size === 0)
        )
          result = null;
      } catch {
        result = null;
      } finally {
        accepting = false;
      }
      if (parts.size > 0) meteredOutcome = 'delivered';
      else if (!journalFailed && result?.kind === 'failed') meteredOutcome = 'failed';
      if (denial.reason && !started) return suppressed(denial.reason);
      if (parts.size === 0 && (contextDenied || !contextCurrent()))
        return suppressed(guardReason());
      if (
        parts.size === 0 &&
        (preferenceDenied || (result?.kind === 'failed' && !addressCurrent()))
      )
        return suppressed('address_preference_changed');
      if (
        (foundPhotos || generatedPhoto || (document && !started && !measurementStarted)) &&
        result?.kind === 'failed' &&
        parts.size === 0 &&
        readyToSend() &&
        save(
          {
            rowId,
            tableVersion: 1,
            reaction: 'silence',
            status: 'pending_checks',
            reason: 'none',
          },
          true,
        )
      ) {
        deliveryOutcome = 'failed';
        report('publication_failed');
        return foundPhotos
          ? 'found_photo_delivery_failed'
          : generatedPhoto
            ? 'generated_photo_delivery_failed'
            : 'document_upload_failed';
      }
      if (
        measurementStarted ||
        result?.kind === 'unknown' ||
        (result?.kind === 'failed' && isCurrent())
      )
        deliveryOutcome = journalFailed ? 'unknown' : (result?.kind ?? 'unknown');
      if (journalFailed) {
        report('journal_failed');
        if (parts.size > 0) report('partial_delivery');
        if (!traceFailed)
          save({
            rowId,
            tableVersion: 1,
            reaction: decision.kind,
            status: 'unknown',
            reason: 'journal_failed',
          });
        return 'journal_failed';
      }
      if (result?.kind !== 'delivered') {
        report('publication_failed');
        if (parts.size > 0) report('partial_delivery');
        const status = result?.kind === 'failed' ? 'failed' : 'unknown';
        if (!traceFailed)
          save({
            rowId,
            tableVersion: 1,
            reaction: decision.kind,
            status,
            reason: parts.size > 0 ? 'partial_delivery' : 'publication_failed',
          });
        return status;
      }
      if (!traceFailed)
        save({
          rowId,
          tableVersion: 1,
          reaction: decision.kind,
          status: 'delivered',
          reason: 'none',
        });
      return 'delivered';
    } catch {
      report('publication_failed');
      return 'failed';
    } finally {
      closed = true;
      if (
        measuredJob !== undefined &&
        deliveryOutcome !== undefined &&
        !(
          (details.durableRecap || details.durableDocument || details.generatedPhoto) &&
          deliveryOutcome !== 'delivered'
        )
      ) {
        try {
          const job = measuredJob,
            outcome = deliveryOutcome;
          if (measurementStarted) measurements.finishPublication(scope, job, outcome);
          else {
            const current = lifecycle.current(scope.chatId);
            if (current.generation === scope.generation)
              lifecycle.transaction(current, (db) => {
                measureStart(db);
                finishMeasuredPublication(db, current, job, outcome);
              });
          }
        } catch {
          /* Сохранённые подтверждения учитываются при восстановлении очереди. */
        }
      }
      if (started && budget && meter) {
        try {
          budget.finish(meter, meteredOutcome);
        } catch {
          /* При потере владения исход восстановится как неизвестный. */
        }
      }
      if (permit) notices.discard(permit);
      if (jobId !== undefined) active.delete(jobId);
    }
  }

  return Object.freeze({
    stats() {
      return Object.freeze({ ...counters });
    },
    async onSettled(work: QueueSettlement, completion: QueueCompletion) {
      const explain = async (fact: string) => {
        const source = await options.storage.contextMessages.get(work.scope, work.messageId);
        const visible = async () =>
          !!source &&
          work.isCurrent() &&
          !!options.port &&
          (await bounded(
            work.signal,
            options.port.canReply(
              work.scope,
              work.signal,
              source.messageId,
              {
                signal: work.signal,
                isCurrent: work.isCurrent,
                allow: async () => work.isCurrent(),
              },
              source.userId,
            ),
          )) === true;
        let feedback: NonNullable<TracePublication['feedback']> = 'guard';
        const text = (await visible())
          ? await work.explainFailure?.(fact, (value) => {
              feedback = value;
            })
          : undefined;
        if (work.jobId !== undefined) {
          const previous = traces.get(work.scope, work.jobId)?.payload.publication;
          if (previous?.status === 'pending_checks')
            traces.publication(work.scope, work.jobId, {
              ...previous,
              feedback: text ? 'complete' : feedback,
            });
        }
        if (text && (await visible())) {
          await publish(
            work,
            { kind: 'complete', text },
            { authorLabels: completion.authorLabels ?? [], requireReply: true },
          );
        } else if (work.jobId !== undefined) {
          const previous = traces.get(work.scope, work.jobId)?.payload.publication;
          if (previous?.status === 'pending_checks')
            traces.publication(
              work.scope,
              work.jobId,
              { ...previous, reaction: 'silence', status: 'suppressed', reason: 'guard' },
              false,
            );
        }
      };
      if (work.route?.isGroupChat && completion.photoRevoked)
        return explain(
          'Доступ к выбранному фото потерян до публикации. Старое описание использовать нельзя.',
        );
      if (
        work.route?.isGroupChat &&
        completion.result?.kind === 'complete' &&
        !completion.result.text.trim() &&
        !completion.document &&
        !completion.generatedPhoto &&
        !completion.foundPhotos?.length
      )
        return explain(
          'В предыдущей реплике не осталось текста или вложения для отправки. Ответь на исходную просьбу по доступным фактам. Если материал не подтверждён, скажи об этом в манере персонажа.',
        );
      if (
        work.route?.isGroupChat &&
        (completion.result?.kind === 'context_limit' ||
          completion.preparationFailure === 'current_message_too_large')
      )
        return explain(
          'Ответ прервался по технической причине. Коротко объясни это с учётом известного предмета просьбы. Не проси повторить доступные сведения или прислать фото. Уточни только при действительной неоднозначности. Не описывай внутреннее устройство.',
        );
      if (
        work.route?.isGroupChat &&
        work.jobId !== undefined &&
        completion.result &&
        [
          'error',
          'attempt_limit',
          'step_limit',
          'tools_not_supported',
          'empty',
          'incomplete',
          'refused',
          'llm_wait_timeout',
          'llm_provider_paused',
        ].includes(completion.result.kind)
      ) {
        const actions = traces.get(work.scope, work.jobId)?.payload.tools;
        if (actions?.length) {
          const observations = actions.slice(-8).map(({ name, outcome }) => ({ name, outcome }));
          return explain(
            'После работы с инструментами итоговый ответ не был получен. Результаты вызовов: ' +
              JSON.stringify(observations) +
              '. Объясни только подтверждённую часть. Успешный вызов сам по себе не подтверждает доставку. Не называй технические идентификаторы.',
          );
        }
      }
      const result = await publish(
        work,
        completion.preparationFailure
          ? { kind: completion.preparationFailure }
          : (completion.result ?? { kind: completion.outcome }),
        {
          ...(completion.recipient && { recipient: completion.recipient }),
          ...(completion.actionAnswer && { actionAnswer: completion.actionAnswer }),
          ...(completion.reviewableReply && { reviewableReply: true }),
          ...(completion.topicReceipt && { topicReceipt: completion.topicReceipt }),
          ...(completion.durableRecap && { durableRecap: true }),
          ...(completion.durableDocument && { durableDocument: true }),
          ...(completion.document && { document: completion.document }),
          ...(completion.documentPrompt && { documentPrompt: completion.documentPrompt }),
          ...(completion.generatedPhoto && { generatedPhoto: completion.generatedPhoto }),
          ...(completion.foundPhotos && { foundPhotos: completion.foundPhotos }),
          ...(completion.localMeme && { localMeme: true }),
          ...(completion.webSources && { webSources: completion.webSources }),
          ...(completion.webSelection && { webSelection: completion.webSelection }),
          ...(completion.webProducts && { webProducts: completion.webProducts }),
          ...(completion.researchPending && { researchPending: completion.researchPending }),
          ...(completion.recapSources && { recapSources: completion.recapSources }),
          ...(completion.recapReply && { recapReply: completion.recapReply }),
          toolSourceIds: completion.toolSourceIds ?? [],
          subjectIds: completion.subjectIds ?? [],
          ...(completion.participantCards ? { participantCards: completion.participantCards } : {}),
          ...(completion.passportCurrent ? { passportCurrent: completion.passportCurrent } : {}),
          ...(completion.toolResultsCurrent
            ? { toolResultsCurrent: completion.toolResultsCurrent }
            : {}),
          ...(completion.verifyToolSources && { verifyToolSources: completion.verifyToolSources }),
          ...(completion.result?.contextRecovery && { contextRecovery: true }),
          authorLabels: completion.authorLabels ?? [],
          ...(completion.addressPreference
            ? { addressPreference: completion.addressPreference }
            : {}),
          ...(completion.photoAccess && { photoAccess: completion.photoAccess }),
          ...(completion.voiceAccess && { voiceAccess: completion.voiceAccess }),
        },
      );
      if (
        completion.foundPhotos &&
        work.jobId !== undefined &&
        work.isCurrent() &&
        !work.signal.aborted
      )
        pendingPhotoAnswer(options.storage, work.scope, work.jobId).clear();
      if (result === 'voice_source_unavailable') {
        if (work.route?.isGroupChat)
          await explain('Доступ к выбранному голосовому сообщению потерян.');
        else await publish(work, { kind: 'complete', text: voiceSourceUnavailable });
      }
      if (result === 'photo_unavailable' || result === 'photo_not_disclosed') {
        if (work.route?.isGroupChat)
          await explain(
            'Выбранное входящее фото стало недоступно перед отправкой, поэтому прежний ответ на его основе отменён.',
          );
        else await publish(work, { kind: result });
      }
      if (result === 'document_source_unavailable' || result === 'document_upload_failed') {
        const text =
          result === 'document_source_unavailable'
            ? 'Выбранный источник больше недоступен. Пришли его вместе с просьбой.'
            : 'Не получилось загрузить файл в VK. Попробуй повторить просьбу.';
        await publish(work, { kind: 'complete', text });
        if (completion.durableDocument && work.jobId !== undefined)
          documentRequestStore(options.storage, work.scope, work.jobId).clear();
      }
      if (result === 'generated_photo_delivery_failed') {
        if (work.route?.isGroupChat)
          await explain('Рисунок готов. Отправка рисунка в эту беседу не удалась.');
        else
          await publish(work, { kind: 'complete', text: 'Не получилось отправить рисунок в VK.' });
        if (work.jobId !== undefined)
          imageGenerationStore(options.storage, work.scope, work.jobId).clear();
      }
      if (result === 'found_photo_delivery_failed') {
        if (completion.localMeme) {
          if (work.route?.kind !== 'initiative')
            await explain('Не удалось приложить мем. Могу пошутить текстом.');
        } else if (work.route?.isGroupChat)
          await explain(
            'Поиск нашёл фото. Приложить найденное фото к ответу в этой беседе не удалось.',
          );
        else
          await publish(work, {
            kind: 'complete',
            text: 'Не получилось отправить найденные фото в VK.',
          });
      }
      if (result === 'context_notice_required') {
        if (work.route?.isGroupChat)
          await explain(
            'Источник для прежнего ответа теперь недоступен. При необходимости попроси указать нужное сообщение.',
          );
        else await publish(work, { kind: 'context_limit' });
      }
    },
    async flood(
      scope: ConnectionScope,
      candidate: FloodNotice,
      guard: { readonly signal: AbortSignal; readonly isCurrent: () => boolean },
    ) {
      const remaining = candidate.receivedAt + fullTimeout - Date.now();
      if (remaining <= 0) return;
      const signal = AbortSignal.any([
        guard.signal,
        AbortSignal.timeout(Math.min(fullTimeout, remaining)),
      ]);
      const { messageId, route, disclosureVersion } = candidate;
      await publish(
        {
          scope,
          messageId,
          route,
          signal,
          isCurrent: () => !signal.aborted && guard.isCurrent(),
          ...(disclosureVersion === null ? {} : { disclosureVersion }),
        },
        { kind: 'mention_flood' },
        { withoutJob: true, flood: candidate },
      );
    },
    async queueFull(
      scope: ConnectionScope,
      messageId: number,
      route: RouteMetadata,
      guard: { readonly signal: AbortSignal; readonly isCurrent: () => boolean },
    ) {
      const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(fullTimeout)]);
      await publish(
        { scope, messageId, route, signal, isCurrent: () => !signal.aborted && guard.isCurrent() },
        { kind: 'queue_full' },
        { withoutJob: true, queueFull: true },
      );
    },
  });
}
