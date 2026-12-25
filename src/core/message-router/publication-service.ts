import { beginDispatch, beginTransmission, workInterval } from '../../storage/token-work';
import { confirmDrawing, recordDrawingRepeat } from '../../storage/drawing-archive';
import { publicationWording, technicalNotice } from './publication-wording';
import type { PersonaReplies } from '../../contracts/persona-reply';
import { bindPrivateWork } from '../../storage/private-context-scope';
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
  readonly authored?: true;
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
  readonly documentFallback?: true;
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
      readonly uploadFailed?: true;
    };
export interface PublicationPort {
  canReply(
    scope: ConnectionScope,
    signal: AbortSignal,
    sourceId?: string,
    guard?: PublicationGuard,
    author?: import('../../contracts/index').UserId,
  ): Promise<boolean | 'reply_unavailable' | 'reply_mismatch'>;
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
  readonly observeReply?: (trace: import('../../storage/trace-types').TracePayload) => void;
  readonly personaReplies: PersonaReplies;
  readonly storage: Storage;
  readonly port?: PublicationPort;
  readonly settleLongTask?: (
    storage: Storage,
    work: QueueSettlement,
    outcome: 'sent' | 'failed' | 'unknown' | 'retry',
  ) => Promise<'exhausted' | undefined>;
  readonly prepareAnswer?: (
    work: QueueSettlement,
    text: string,
    input: {
      userId: import('../../contracts/index').UserId;
      mention?: NonNullable<PublicationRequest['mention']>;
      caption?: string;
      format?: 'pdf' | 'txt';
      createdText?: NonNullable<PublicationRequest['document']>;
      incompatible: boolean;
      sourceIds: readonly number[];
      longTask: boolean;
    },
  ) => Promise<{
    text: string;
    document?: NonNullable<PublicationRequest['document']>;
    fallbackText?: string;
    fallbackLimit?: number;
    incomplete?: true;
  } | null>;
  readonly actions?: ActionSender;
  readonly noticeIntervalMs?: number;
  readonly queueFullTimeoutMs?: number;
  readonly onFailure?: (code: PublicationFailure) => void;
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
      readonly authored?: QueueCompletion['authored'];
      readonly longTaskFinal?: true;
      readonly answerCaption?: string;
      readonly answerFormat?: 'pdf' | 'txt';
      readonly reviewableReply?: true;
      readonly actionAnswer?: QueueCompletion['actionAnswer'];
      readonly recipient?: QueueCompletion['recipient'];
      readonly topicReceipt?: QueueCompletion['topicReceipt'];
      readonly durableRecap?: true;
      readonly durableDocument?: true;
      readonly document?: QueueCompletion['document'];
      readonly documentPrompt?: QueueCompletion['documentPrompt'];
      readonly generatedPhoto?: QueueCompletion['generatedPhoto'];
      readonly drawingWording?: QueueCompletion['drawingWording'];
      readonly foundPhotos?: QueueCompletion['foundPhotos'];
      readonly archivedIds?: QueueCompletion['archivedIds'];
      readonly localMeme?: QueueCompletion['localMeme'];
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
    let author: ReturnType<typeof publicationWording> | undefined;
    let deliveryMs = 0;
    let confirmedParts = 0,
      topicConfirmed = false;
    let memeAsText = false;
    let imageCaption: 'ok' | 'empty' | undefined;
    let documentAttempted = false,
      documentFallback = false;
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
        const result =
          mediaFailed || memeAsText
            ? 'failed'
            : pub.status === 'delivered'
              ? 'ok'
              : pub.status === 'unknown'
                ? 'unknown'
                : 'failed';
        if (details.generatedPhoto && imageCaption)
          deliveryMedia.push({
            operation: 'image_caption',
            source: 'generated',
            outcome: imageCaption,
          });
        if (details.generatedPhoto)
          deliveryMedia.push({
            operation: 'delivered_photo',
            source: 'generated',
            outcome: result,
          });
        if (details.foundPhotos?.length || details.document?.replyPhoto)
          deliveryMedia.push({
            operation: 'delivered_photo',
            source: details.archivedIds
              ? 'attachment'
              : details.localMeme
                ? 'generated'
                : 'internet',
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
            ...(details.localMeme && { localMeme: true }),
            ...(documentAttempted &&
              (mediaFailed || ['delivered', 'failed', 'unknown'].includes(pub.status)) && {
                fileOutcome:
                  documentFallback || mediaFailed || pub.status === 'failed'
                    ? 'failed'
                    : pub.status === 'delivered'
                      ? 'ok'
                      : 'unknown',
              }),
            ...(pub.status !== 'allowed' && {
              wordingMs: Math.round(author?.duration() ?? 0),
              deliveryMs: Math.round(deliveryMs),
            }),
            topicConfirmed,
            ...(reviewResult && { review: reviewResult }),
          })
        ) {
          if (options.observeReply && pub.status !== 'allowed') {
            try {
              const saved = traces.get(traceScope, jobId);
              if (saved) options.observeReply(saved.payload);
            } catch {
              // Недоступность оценки не меняет записанную квитанцию.
            }
          }
          return true;
        }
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
        if (photoStatus === 'photo_unavailable') {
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
      scope = lifecycle.transaction(work.scope, (db) => {
        const issued = lifecycle.current(work.scope.chatId, true);
        if (!route.isGroupChat) bindPrivateWork(db, issued, work.messageId);
        return issued;
      });
      const addressCurrent = () => {
        if (!addressPreference) return true;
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
          if (author && !author.current()) return false;
          return (
            (!withoutJob && !fixedContextNotice && !details.recipient) ||
            notices.sourceVisible(scope, work.messageId)
          );
        } catch {
          return false;
        }
      }
      const readyToSend = () => isCurrent() && addressCurrent() && contextCurrent();
      const settings = await options.storage.chats.get(scope);
      if (!settings || !readyToSend()) return suppressed(guardReason());
      let decision = publicationDecision(route, settings, outcome);
      let action = decision.kind === 'answer' ? details.actionAnswer : undefined;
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
        details.verifyToolSources &&
        !(await details.verifyToolSources(work.signal).catch(() => false))
      ) {
        if (decision.kind === 'answer' && !details.contextRecovery && readyToSend())
          return 'document_source_unavailable';
        return suppressed('tool_source_unavailable');
      }
      if (!readyToSend()) return suppressed(guardReason());
      let preparedCurrent: (() => boolean) | undefined;
      const guard: PublicationGuard = {
        signal: work.signal,
        isCurrent,
        async allow() {
          if (!isCurrent() || !contextCurrent() || preparedCurrent?.() === false) return false;
          const latest = await options.storage.chats.get(scope);
          return (
            !!latest &&
            isCurrent() &&
            contextCurrent() &&
            preparedCurrent?.() !== false &&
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
        options.port.canReply(
          scope,
          work.signal,
          source.messageId,
          guard,
          route.isGroupChat && route.kind !== 'initiative' ? source.userId : undefined,
        ),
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
        ((route.isGroupChat && route.kind !== 'initiative') ||
          decision.kind === 'notice' ||
          details.requireReply ||
          action ||
          details.durableRecap ||
          details.document ||
          details.generatedPhoto ||
          details.foundPhotos ||
          voiceAccess) &&
        reply !== true
      )
        return suppressed(typeof reply === 'string' ? reply : 'no_reply');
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
        const id = measuredJob;
        if (id !== undefined && !measurementStarted)
          lifecycle.transaction(scope, (db) => {
            measureStart(db);
            beginTransmission(db, scope, id, Date.now());
          });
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
      let replyToMessageId =
        reply === true && (!details.longTaskFinal || route.isGroupChat)
          ? source.messageId
          : undefined;
      const target =
        decision.kind === 'answer' && route.isGroupChat ? details.recipient : undefined;
      // Адресат мог измениться между проверкой источника и отправкой.
      let replyAuthor =
        route.isGroupChat && route.kind !== 'initiative' && replyToMessageId
          ? source.userId
          : undefined;
      if (replyAuthor) addressing = 'reply';
      let mention: PublicationRequest['mention'];
      const selectTarget = async (fallback: boolean) => {
        if (!target) return true;
        replyAuthor = undefined;
        mention = undefined;
        targetCurrent = () => true;
        replyToMessageId = source.messageId;
        if (reply !== true || !source.messageId || !options.port || !readyToSend()) return false;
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
            )) === true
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
      if (details.longTaskFinal && (target || action || (route.isGroupChat && !replyToMessageId)))
        return suppressed('no_reply');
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
      let document = decision.kind === 'answer' ? details.document : undefined;
      let fallbackText: string | undefined;
      let fallbackLimit: number | undefined;

      let incomplete = false;
      const sourceIds = [
        ...new Set([
          work.messageId,
          ...(review?.row ? [review.row.id] : []),
          ...(target?.kind === 'message' && replyAuthor ? [target.id] : []),
          ...(jobId === undefined
            ? []
            : (traces.get(scope, jobId)?.payload.context?.messageIds ?? [])),
          ...(details.toolSourceIds ?? []),
          ...(recapSources?.sourceIds ?? []),
          ...(participantCards?.sourceIds ?? []),
        ]),
      ];
      const createdText =
        details.durableDocument &&
        !details.longTaskFinal &&
        document?.files.length === 1 &&
        !document.replyPhoto &&
        document.files[0]?.file.name === 'document.txt'
          ? document
          : undefined;
      if (
        decision.kind === 'answer' &&
        options.prepareAnswer &&
        !action &&
        !voice &&
        (!document || createdText) &&
        addressing !== 'clarification'
      ) {
        const prepared = await options.prepareAnswer(
          { ...work, scope, isCurrent: () => readyToSend() && targetCurrent() },
          text,
          {
            userId: source.userId,
            ...(mention && { mention }),
            ...(details.answerCaption && { caption: details.answerCaption }),
            ...(details.answerFormat && { format: details.answerFormat }),
            ...(createdText && { createdText }),
            incompatible: !!(details.generatedPhoto || details.foundPhotos?.length),
            sourceIds,
            longTask: !!details.longTaskFinal,
          },
        );
        if (!prepared || !readyToSend() || !targetCurrent()) return suppressed(guardReason());
        if (prepared.document && !details.longTaskFinal && !mention && !replyToMessageId)
          return suppressed('no_reply');
        text = prepared.text;
        document = prepared.document;
        fallbackText = prepared.fallbackText;
        fallbackLimit = prepared.fallbackLimit;
        incomplete = !!prepared.incomplete;
      }
      author = publicationWording(
        options.storage,
        options.personaReplies,
        work,
        scope,
        details.authored,
      );
      const wording = author.write;
      const technical = decision.kind === 'notice' && technicalNotice(decision.template);
      const textless = action?.request && !action.request.text;
      if (!technical && !textless && !voice && !details.localMeme) {
        const purpose =
          decision.kind === 'notice'
            ? 'notice'
            : (details.drawingWording ??
              (details.generatedPhoto
                ? 'imageCaption'
                : document || details.foundPhotos
                  ? 'caption'
                  : details.durableRecap || details.recapReply
                    ? 'recap'
                    : 'action'));
        const written = await wording(
          text,
          purpose,
          action?.request?.id,
          decision.kind === 'notice' ? decision.template : undefined,
        );
        if (written === undefined || !readyToSend() || !targetCurrent())
          return suppressed(guardReason());
        // У проверенного документа есть собственная подпись. Ошибка вступления
        // не означает, что не удалось подготовить или доставить сам документ.
        if (details.generatedPhoto && (purpose === 'imageCaption' || purpose === 'editCaption')) {
          text = author.technical() ? '' : written.trim();
          imageCaption = text ? 'ok' : 'empty';
        } else if (!(document && purpose === 'caption' && author.technical())) text = written;
        if (author.technical()) action = undefined;
        if (action)
          action = action.withWording?.(text) ?? {
            ...action,
            text,
            ...(action.request?.text && { request: { ...action.request, text } }),
          };
      }
      const replyFields = () => (replyToMessageId === undefined ? {} : { replyToMessageId });
      const progress =
        decision.kind === 'answer' && details.durableRecap && jobId !== undefined
          ? recapRequestStore(options.storage, scope, jobId)
          : undefined;
      const generatedPhoto = decision.kind === 'answer' ? details.generatedPhoto : undefined;
      let foundPhotos =
        decision.kind === 'answer' && details.foundPhotos?.length && jobId !== undefined
          ? {
              ...webPhotoPublication(
                options.storage,
                scope,
                jobId,
                details.foundPhotos,
                details.localMeme && details.localMeme !== true
                  ? details.localMeme.scene
                  : undefined,
              ),
              ...(details.localMeme && { imageOnly: true as const }),
            }
          : undefined;
      if (
        foundPhotos &&
        !details.archivedIds &&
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
      const documentProgress =
        decision.kind === 'answer' &&
        (details.durableDocument || (document && (!details.document || details.longTaskFinal))) &&
        jobId !== undefined
          ? documentRequestStore(options.storage, scope, jobId)
          : undefined;
      if (documentProgress && document && !details.document) {
        const binding = documentProgress.answerBinding();
        if (!binding || !binding.current()) return suppressed('guard');
        preparedCurrent = binding.current;
      }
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
              if (details.archivedIds && foundPhotos && last)
                recordDrawingRepeat(db, scope, details.archivedIds, messageId, Date.now());
              if (generatedPhoto && last)
                confirmDrawing(db, scope, work.messageId, messageId, Date.now());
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
              action.fallbackConfirmed(db, messageId, part.text);
            if (effects.web && effects.freshLast && details.webProducts)
              recordProductSelection(db, scope, messageId, work.messageId, details.webProducts);
            if (effects.web && effects.freshLast && details.researchPending)
              recordResearchPending(db, scope, messageId, work.messageId);
            if (
              !route.isGroupChat &&
              details.topicReceipt &&
              effects.completeTopic &&
              contextCurrent()
            )
              topicConfirmed =
                confirmTopicDelivery(db, scope, details.topicReceipt, [...parts, messageId]) ===
                true;
            if (
              details.recapReply &&
              (details.recapReply.known ? effects.knownRecap : effects.recap)
            )
              confirmRecapReply(db, scope, work.messageId, messageId, details.recapReply);
            if (last && progress) progress.clear();
            // У плана квитанция закрывает приём поправок до удаления самой
            // работы. long_drop очистит и файл, и квитанцию в той же транзакции.
            if (last && documentProgress && !details.longTaskFinal) documentProgress.clear();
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
        const onUpload = (from: number, through: number) => {
          const id = measuredJob;
          if (id === undefined) return;
          try {
            lifecycle.transaction(scope, (db) =>
              workInterval(db, scope, id, 'upload', from, through),
            );
          } catch {
            /* Закрытие подключения не меняет исход загрузки. */
          }
        };
        const send = () => {
          const request: PublicationRequest = {
            authored: true,
            scope,
            kind,
            text,
            ...replyFields(),
            ...(replyAuthor && { replyAuthor }),
            ...(addressing === 'clarification' && { replyAuthor: source.userId }),
            ...(mention && { mention }),
            ...guard,
            ...(voice && { voice: voice.publication }),
            ...(document && { document: { ...document, onUpload } }),
            ...(documentFallback && { documentFallback: true }),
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
                  action?.confirmed?.(db, messageId, version);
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
                const written =
                  fallback === action?.text ? text : await wording(fallback, 'notice');
                if (!written || !readyToSend()) return { kind: 'failed', confirmedParts: 0 };
                text = written;
                if (action) action = { ...action, fallback: text };
                return port.publish({ ...request, text });
              },
            ),
          );
        };
        const dispatch = async () => {
          const sendingAt = Date.now();
          const id = measuredJob;
          if (id !== undefined)
            lifecycle.transaction(scope, (db) => beginDispatch(db, scope, id, sendingAt));
          const start = performance.now(),
            before = author?.duration() ?? 0;
          try {
            return await send();
          } finally {
            // Оформление после отказа действия уже учтено отдельно.
            deliveryMs += Math.max(
              0,
              performance.now() - start - ((author?.duration() ?? 0) - before),
            );
          }
        };
        documentAttempted = !!document;
        result = await dispatch();
        // Только отказ загрузчика до messages.send. Не повторяем запрос к модели,
        // выполнение действия или отправку с неподтверждённым исходом.
        const media = document ?? (details.localMeme ? foundPhotos : undefined);
        if (
          result?.kind === 'failed' &&
          result.uploadFailed &&
          result.confirmedParts === 0 &&
          !started &&
          !measurementStarted &&
          !parts.size &&
          !details.longTaskFinal &&
          route.kind !== 'initiative' &&
          media &&
          media.part.attemptedAt === null &&
          !media.part.receipt &&
          (fallbackText || (details.localMeme && foundPhotos))
        ) {
          if (
            !readyToSend() ||
            !targetCurrent() ||
            !(await guard.allow()) ||
            (details.verifyToolSources &&
              !(await details.verifyToolSources(work.signal).catch(() => false))) ||
            !readyToSend() ||
            !targetCurrent()
          )
            return suppressed(guardReason());
          if (document && fallbackText) {
            const written = await wording(fallbackText, 'documentFallback');
            if (!written || !readyToSend()) return suppressed(guardReason());
            text =
              fallbackLimit !== undefined && Buffer.byteLength(written) > fallbackLimit
                ? fallbackText
                : written;
            document = undefined;
            documentFallback = true;
          } else {
            // Обе строки остаются в том же порядке при переходе от картинки к тексту.
            const written = await wording(text, 'action');
            if (!written || !readyToSend()) return suppressed(guardReason());
            text = written;
            foundPhotos = undefined;
            memeAsText = true;
          }
          result = await dispatch();
        }
        if (
          target &&
          !document &&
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
            (await bounded(
              work.signal,
              port.canReply(scope, work.signal, source.messageId, guard, source.userId),
            )) !== true ||
            !(await selectTarget(true)) ||
            !(await guard.allow())
          )
            return suppressed('no_reply');
          const written = await wording(text, 'action');
          if (!written || !readyToSend()) return suppressed(guardReason());
          text = written;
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
        (foundPhotos ||
          generatedPhoto ||
          (document &&
            !started &&
            !measurementStarted &&
            document.part.attemptedAt === null &&
            !document.part.receipt)) &&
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
        report('publication_failed');
        // До отправки сообщения результат долгой работы остаётся в очереди.
        // Завершать измерение можно только при окончательном исходе.
        if (details.longTaskFinal && document) return 'retry';
        deliveryOutcome = 'failed';
        if (documentProgress) documentProgress.clear();
        if (progress) progress.clear();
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
      return details.longTaskFinal && incomplete ? 'failed' : 'delivered';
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
      if (completion.queueFull) {
        await publish(work, { kind: 'queue_full' }, { queueFull: true, withoutJob: true });
        return;
      }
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
        const persona = await options.storage.contextState.persona(work.scope);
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
            {
              authored: { text, version: persona?.ref ?? null },
              authorLabels: completion.authorLabels ?? [],
              requireReply: true,
            },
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
      if (work.route?.isGroupChat && work.route.kind !== 'initiative' && completion.photoRevoked)
        return explain(
          'Доступ к выбранному фото потерян до публикации. Старое описание использовать нельзя.',
        );
      // При исчерпании ресурсов не просим модель ещё раз объяснить свой сбой.
      // Вызовы инструментов и незаконченный текст не могут стать ответом.
      const empty =
        completion.result?.kind === 'complete' &&
        !completion.result.text.trim() &&
        !completion.actionAnswer &&
        !completion.document &&
        !completion.generatedPhoto &&
        !completion.foundPhotos?.length;
      // Успешный обычный ответ иногда целиком состоит из неподтверждённых
      // ссылок. После их удаления сохраняем прежний путь для ответа по фактам.
      if (
        empty &&
        completion.reviewableReply &&
        work.route?.isGroupChat &&
        work.route.kind !== 'initiative' &&
        !completion.result?.contextRecovery &&
        !completion.result?.summary.responseRecovery &&
        !completion.preparationFailure
      )
        return explain(
          'В предыдущей реплике не осталось текста или вложения для отправки. Ответь на исходную просьбу по доступным фактам. Если материал не подтверждён, скажи об этом в манере персонажа.',
        );
      const result = await publish(
        work,
        completion.preparationFailure
          ? { kind: completion.preparationFailure }
          : empty
            ? { kind: 'empty' }
            : (completion.result ?? { kind: completion.outcome }),
        {
          ...(completion.authored && { authored: completion.authored }),
          ...(completion.recipient && { recipient: completion.recipient }),
          ...(completion.longTaskFinal && { longTaskFinal: true }),
          ...(completion.answerCaption && { answerCaption: completion.answerCaption }),
          ...(completion.answerFormat && { answerFormat: completion.answerFormat }),
          ...(completion.actionAnswer && { actionAnswer: completion.actionAnswer }),
          ...(completion.reviewableReply && { reviewableReply: true }),
          ...(work.route?.isGroupChat === false &&
            completion.topicReceipt && { topicReceipt: completion.topicReceipt }),
          ...(completion.durableRecap && { durableRecap: true }),
          ...(completion.durableDocument && { durableDocument: true }),
          ...(completion.document && { document: completion.document }),
          ...(completion.documentPrompt && { documentPrompt: completion.documentPrompt }),
          ...(completion.generatedPhoto && { generatedPhoto: completion.generatedPhoto }),
          ...(completion.drawingWording && { drawingWording: completion.drawingWording }),
          ...(completion.foundPhotos && { foundPhotos: completion.foundPhotos }),
          ...(completion.localMeme && { localMeme: completion.localMeme }),
          ...(completion.archivedIds && { archivedIds: completion.archivedIds }),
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
      if (completion.longTaskFinal) {
        const delivery = await options.settleLongTask?.(
          options.storage,
          work,
          result === 'delivered'
            ? 'sent'
            : result === 'retry'
              ? 'retry'
              : result === 'unknown' || result === 'journal_failed' || work.signal.aborted
                ? 'unknown'
                : 'failed',
        );
        if (delivery === 'exhausted') {
          try {
            await publish(
              work,
              {
                kind: 'complete',
                text: 'Все этапы выполнены, но загрузить файл в VK за несколько попыток не удалось.',
              },
              {
                longTaskFinal: true,
                toolSourceIds: completion.toolSourceIds ?? [],
                ...(completion.toolResultsCurrent && {
                  toolResultsCurrent: completion.toolResultsCurrent,
                }),
              },
            );
          } finally {
            await options.settleLongTask?.(options.storage, work, 'failed');
          }
        }
        return;
      }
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
      if (result === 'photo_unavailable') {
        if (work.route?.isGroupChat)
          await explain(
            'Выбранное входящее фото стало недоступно перед отправкой, поэтому прежний ответ на его основе отменён.',
          );
        else await publish(work, { kind: result });
      }
      if (result === 'document_source_unavailable' || result === 'document_upload_failed') {
        if (result === 'document_upload_failed') await publish(work, { kind: result });
        else
          await publish(work, {
            kind: 'complete',
            text: 'Выбранный источник больше недоступен. Пришли его вместе с просьбой.',
          });
        if (completion.durableDocument && work.jobId !== undefined)
          documentRequestStore(options.storage, work.scope, work.jobId).clear();
      }
      if (result === 'generated_photo_delivery_failed') {
        if (work.jobId !== undefined)
          imageGenerationStore(options.storage, work.scope, work.jobId).failedDelivery();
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
      const { messageId, route } = candidate;
      await publish(
        {
          scope,
          messageId,
          route,
          signal,
          isCurrent: () => !signal.aborted && guard.isCurrent(),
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
