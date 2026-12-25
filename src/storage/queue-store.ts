import { enterWork, exitWork } from './token-work';
import type { ToolActor, ToolOutcome } from '../contracts/tool-activity';
import {
  pruneActivity,
  beginToolActivity,
  finishToolActivity,
  mediaActivity,
} from './tool-activity';
import { acknowledgeReference, previousReadCurrent } from './private-context-read';
import {
  consumeLongClarification,
  holdAuthorWork,
  linkTaskReply,
  maintainLongTasks,
} from './long-task-queue';
import {
  applyConversationCommand,
  discardPrivateInput,
  isPrivateCommandReply,
  switchPrivateReply,
} from './private-contexts';
import { unverifiedOriginal, type ConversationResult } from '../core/context/private-conversation';
import { bindPrivateWork, inPrivateScope } from './private-context-scope';
import { claimVoiceDecision } from './voice-decision';
import { pruneRouting, recordRouting } from './routing-diagnostics';
import { openChoice } from './group-choices';
import { tagModelAttempt } from './media-token-store';
import { writeMediaBucket, rememberMediaAsset } from './media-activity-store';
import type { MediaActivity } from '../contracts/media-activity';
import { imageBudgetWindowMs } from '../contracts/image-generation';
import { linkTopicReply } from './conversation-topics';
import { claimRecapInput } from './recap-clarifications';
import { openPollCheckpoint } from './poll-checkpoint';
import { acceptQuestionnaireInput, answerableAttempt } from './questionnaire-input';
import { acceptInvitationInput } from './questionnaire-invitation-input';
import { isSaveSubmittedQuestionnaire } from '../core/questionnaire/text';
import {
  groupReplyAssessmentCurrent,
  groupInitiativeDenial,
  groupReplyInitiativeCurrent,
  readGroupReplyAssessment,
  rememberGroupReplyAssessment,
} from './group-reply-gate-store';
import { createLlmRecoveryStore } from './llm-recovery-store';
import {
  addChatMetrics,
  pruneChatMetrics,
  markMediaRequest,
  recordChatMetric,
  recordFailedModelAttempt,
  recordSentModelAttempt,
  recoverMeasuredPublications,
  finishMeasuredPublication,
} from './chat-request-metrics-store';
import type { JobMetricEvent, MetricsSeries, ModelStep } from '../contracts/chat-metrics';
import type { LlmRecoverySettings } from '../core/llm-recovery';
import { rememberProfileUpdate } from './profile-update-intake';
import { recordParticipantRequest } from './participant-activity-store';
import { noteParticipantMessage } from './participant-registry';
import {
  acceptsHistoryInput,
  applyHistoryRetention,
  historySourcesVisible,
  pruneHistoryMessages,
} from './history-retention-store';
import { initialTrace, startTrace, minimalTrace } from './trace-store';
import type { TraceBackend } from './trace-store';
import type { TracePayload } from './trace-types';
import { encodeTrace } from './trace-validation';
import { createChatStore } from './chats';
import type {
  RoutedQueueCallback,
  RoutedAdmission,
  RouteMetadata,
  QueueConfig,
  QueueDecision,
  QueueAdmission,
  QueueWork,
  QueueOutcome,
  QueueRecord,
  FloodNotice,
  ResponsePublication,
  ResponsePublicationAdmission,
  DirectRoute,
  InitiativeDenial,
} from './queue-types';
import { createMessageStore, readMessage, validateMessage } from './messages';
import type { MessageInput } from './types';
import type { LlmUsage } from '../llm/types';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import type { Connection } from './connection';
import type { LifecycleBackend } from './lifecycle-store';
import { StorageError } from './errors';
import { requireInput, timestamp } from './validation';
import { readChatControl } from './chat-control-store';
import {
  admitRequestQuota,
  checkRequestQuota,
  pruneRequestQuota,
  releaseRequestQuota,
} from './request-quota-store';
import {
  canStartDocumentProcessing,
  pruneDocumentQuota,
  releaseDocumentQuota,
  reserveDocumentQuota,
  startDocumentProcessing,
} from './document-quota-store';
import {
  canReserveTokens,
  type FinalBudget,
  deleteUnsentTokenReservation,
  insertTokenReservation,
  pruneTokenBudget,
  reconcileTokenReservation,
  type TokenReservation,
} from './token-budget-store';
import {
  createAutonomousQuotaStore,
  autonomousQuotaState,
  recordAutonomousReaction,
  pruneAutonomousQuota,
  restoreAutonomousQuota,
  type AutonomousReservation,
} from './autonomous-quota-store';
import { activeMentionFlood, admitMention, pruneMentionFlood } from './mention-flood-store';
import {
  finishResponse,
  noticePeriodAvailable,
  pruneResponseRate,
  recoverResponseRate,
  responseAlreadyStarted,
  responseSlotAvailable,
  startResponse,
} from './response-rate-store';
import type { ResponseRateOutcome } from './response-rate-store';
import type { NoticeBackend, NoticeReceipt } from './notice-types';
import type { ResponseRateConfig } from '../core/chat-limits/response-rate-config';
import type { ChatLimits } from '../core/chat-limits/config';
import {
  dueQuestions,
  initiativeDenial,
  questionEvidence,
  removeWaitingQuestion,
  waitForQuestion,
} from './autonomous-questions';
import type { InitiativeCause } from '../core/message-router/autonomous-rules';
export function createQueueBackend(
  connection: Connection,
  lifecycle: LifecycleBackend,
  traces: TraceBackend,
  messageRetentionDays?: number,
) {
  connection.run((db) =>
    db.function('is_questionnaire_save', { deterministic: true }, (text) =>
      Number(typeof text === 'string' && isSaveSubmittedQuestionnaire(text)),
    ),
  );
  const retentionMs =
    messageRetentionDays === undefined ? undefined : messageRetentionDays * 86_400_000;
  const sources = new WeakMap<QueueWork, readonly number[]>();
  const rejectedChecks = new WeakSet<QueueWork>();
  const runningRevisions = new WeakMap<QueueWork, number>();
  // Только текущая порция знает, что прежняя попытка вернула ошибку.
  // При потере процесса незакрытый счётчик в БД по-прежнему запрещает повтор.
  type PendingCall = { mainStep?: number; failed: boolean };
  const pendingCalls = new WeakMap<QueueWork, Set<PendingCall>>();
  type QuotaStore = ReturnType<typeof createAutonomousQuotaStore>;
  const initiativePublications = new WeakMap<
    ResponsePublication,
    {
      reservation: AutonomousReservation;
      attempt: number;
      quota: QuotaStore;
    }
  >();
  function owned(db: Database, token: string) {
    const row = db
      .prepare('SELECT token,expires_at AS expires FROM queue_lease WHERE singleton=1')
      .get() as { token: string | null; expires: number };
    if (row.token !== token || row.expires <= Date.now())
      throw new StorageError('queue_lost_ownership');
    return row.expires;
  }
  function transaction<T>(token: string, operation: (db: Database) => T): T {
    return connection.run((db) =>
      db
        .transaction(() => {
          owned(db, token);
          const result = operation(db);
          owned(db, token);
          return result;
        })
        .immediate(),
    );
  }
  function currentWork(db: Database, work: QueueWork): boolean {
    const expected = runningRevisions.get(work);
    if (expected === undefined) return false;
    if (work.route?.isGroupChat === false && !previousReadCurrent(db, work.scope, work.messageId))
      return false;
    try {
      if (lifecycle.assertScope(db, work.scope).revision !== expected) return false;
      if (!work.route) return true;
      return (
        readChatControl(db, work.scope.chatId).responseRevision === (work.controlRevision ?? 0)
      );
    } catch (error) {
      if (
        error instanceof StorageError &&
        (error.code === 'stale_scope' || error.code === 'uncertain_connection')
      )
        return false;
      throw error;
    }
  }
  function turn(db: Database, scope: { readonly chatId: string; readonly generation: number }) {
    const row = db
      .prepare(
        'UPDATE queue_lease SET sequence=sequence+1 WHERE singleton=1 AND sequence<9007199254740991 RETURNING sequence',
      )
      .get() as { sequence: number } | undefined;
    if (!row) throw new StorageError('operation_failed');
    db.prepare(
      'INSERT INTO queue_turns(chat_id,generation,served) VALUES(?,?,?) ON CONFLICT(chat_id) DO UPDATE SET served=excluded.served',
    ).run(scope.chatId, scope.generation, row.sequence);
  }
  function canQueue(db: Database, chatId: string, config: QueueConfig, now: number) {
    const { total, local } = db
      .prepare(
        `SELECT count(*) AS total,count(CASE WHEN chat_id=? THEN 1 END) AS local
      FROM queue_jobs WHERE (state='queued' OR (state='running' AND author_probe=1)) AND id NOT IN (SELECT job_id FROM author_work_pauses) AND id NOT IN (SELECT job_id FROM long_tasks WHERE state NOT IN ('active','ready') OR wake_at>?) AND (expires_at>? OR id IN (
        SELECT job_id FROM long_tasks WHERE state IN ('active','ready') AND expires_at>?
        UNION ALL SELECT job_id FROM recap_requests UNION ALL SELECT job_id FROM document_requests WHERE expires_at>?
        UNION ALL SELECT job_id FROM image_generation_requests WHERE standalone=1 AND expires_at>?
      ))`,
      )
      .get(chatId, now, now, now, now, now) as { total: number; local: number };
    return total < config.maxQueuedTotal && local < config.maxQueuedPerChat;
  }
  function initializeTurn(db: Database, scope: ConnectionScope) {
    if (
      !db
        .prepare(
          "SELECT 1 FROM queue_jobs WHERE chat_id=? AND state IN ('queued','running') LIMIT 1",
        )
        .get(scope.chatId)
    )
      turn(db, scope);
  }
  function initiativeRoute(cause: InitiativeCause): RouteMetadata {
    return { kind: 'initiative', mode: 'active', isGroupChat: true, cause };
  }
  function currentGroupReply(db: Database, work: QueueWork, now: number) {
    const row = readGroupReplyAssessment(db, work.scope, work.messageId);
    return row?.state === 'queued' && groupReplyAssessmentCurrent(db, work.scope, row, now)
      ? row
      : null;
  }
  function currentInitiative(
    db: Database,
    work: QueueWork,
    now: number,
  ): InitiativeDenial | undefined {
    if (work.route?.kind !== 'initiative') return undefined;
    if (!currentWork(db, work)) return 'initiative_mode';
    if (work.groupReplyAssessment === 'initiative') {
      if (work.expiresAt !== undefined && work.expiresAt <= now) return 'initiative_expired';
      const row = currentGroupReply(db, work, now);
      if (!row) return 'initiative_source';
      return (
        groupInitiativeDenial(db, work.scope, work.messageId, row.frontier, now) ??
        (groupReplyInitiativeCurrent(db, work.scope, row) ? undefined : 'initiative_mode')
      );
    }
    const revision = db
      .prepare('SELECT initiative_revision AS revision FROM queue_jobs WHERE id=?')
      .get(work.id) as { revision: number | null } | undefined;
    if (
      revision?.revision == null ||
      revision.revision !== lifecycle.assertScope(db, work.scope).revision
    )
      return 'initiative_mode';
    const denial = initiativeDenial(
      db,
      work.scope.chatId,
      work.messageId,
      work.initiativeEvidenceId,
      work.route.cause === 'unanswered',
      now,
    );
    return (
      denial ?? (activeMentionFlood(db, work.scope, now) !== null ? 'initiative_flood' : undefined)
    );
  }
  function beforeInitiative(
    db: Database,
    work: QueueWork,
    limits: ChatLimits | undefined,
    responseRate: ResponseRateConfig | undefined,
    now: number,
  ): InitiativeDenial | undefined {
    if (work.route?.kind !== 'initiative') return undefined;
    if (work.expiresAt !== undefined && work.expiresAt <= now) return 'initiative_expired';
    const denial = currentInitiative(db, work, now);
    if (denial) return denial;
    if (!limits || !autonomousQuotaState(db, work.scope, limits, now, true).allowed)
      return 'initiative_quota';
    if (
      !responseRate ||
      !responseSlotAvailable(db, work.scope, responseRate.responsesPerMinute, now)
    )
      return 'initiative_rate';
    return undefined;
  }
  function workSourcesVisible(db: Database, work: QueueWork, originalOnly: boolean) {
    return inPrivateScope(db, work.scope, () =>
      historySourcesVisible(
        db,
        work.scope.chatId,
        originalOnly ? [work.messageId] : (sources.get(work) ?? [work.messageId]),
      ),
    );
  }
  function running(db: Database, token: string, work: QueueWork, originalOnly = false): boolean {
    return (
      currentWork(db, work) &&
      (work.groupReplyAssessment !== 'name' || currentGroupReply(db, work, Date.now()) !== null) &&
      workSourcesVisible(db, work, originalOnly) &&
      !!db
        .prepare(
          `SELECT j.id FROM queue_jobs j
      JOIN chat_connections c ON c.chat_id=j.chat_id AND c.generation=j.generation
      LEFT JOIN chats s ON s.chat_id=j.chat_id
      WHERE j.id=? AND j.owner=? AND j.state='running' AND j.author_revision=? AND c.state='active'
        AND coalesce(s.enabled,1)=1 AND (j.route_kind IS NULL OR s.response_mode!='silent')`,
        )
        .get(work.id, token, work.authorRevision ?? 0)
    );
  }
  const messages = createMessageStore(connection);
  return {
    transaction,
    historyConfigured: retentionMs !== undefined,
    admitRouted(
      token: string,
      scope: ConnectionScope,
      message: MessageInput,
      decision: RoutedQueueCallback,
      config: QueueConfig,
      guard?: import('./queue-types').RoutedAdmissionGuard,
      responseRate?: ResponseRateConfig,
      autonomous = false,
      serviceInput?: true,
      voiceId?: number,
      authorControl = true,
    ): RoutedAdmission {
      const observedAt = Date.now();
      let choiceStage: import('./group-choices').ChoiceObservation | undefined;
      const result: RoutedAdmission = transaction(token, () =>
        lifecycle.transaction(scope, (db) => {
          const gate = guard?.();
          if (gate && !gate.journal) return { admission: { status: 'paused' }, decision: null };
          let chosen: import('./queue-types').RoutedQueueDecision | null = null;
          let receivedAt = 0;
          let conversationResult: ConversationResult | undefined;
          let floodNotice: FloodNotice | undefined;
          const admission = this.admit(
            token,
            scope,
            message,
            (snapshot) => {
              receivedAt = snapshot.receivedAt;
              const settings = createChatStore(connection).get(scope.chatId);
              requireInput(settings);
              if (
                autonomous &&
                message.isGroupChat &&
                message.senderBot === false &&
                message.replyToMessageId
              ) {
                recordAutonomousReaction(db, scope, message.replyToMessageId, snapshot.receivedAt);
              }
              const value: unknown = decision(
                Object.freeze({ ...snapshot, settings: Object.freeze(settings) }),
              );
              if (value instanceof Promise) {
                void value.catch(() => {});
                throw new StorageError('invalid_input');
              }
              requireInput(value !== null && typeof value === 'object');
              const initial = value as import('./queue-types').RoutedQueueDecision;
              const choice =
                initial.checkChoice &&
                !initial.route &&
                gate?.ordinary !== false &&
                settings.responseMode !== 'silent' &&
                openChoice(
                  db,
                  scope,
                  snapshot.message.id,
                  snapshot.receivedAt,
                  undefined,
                  (stage) => {
                    choiceStage = stage;
                  },
                );
              if (!initial.checkChoice && initial.reason === 'not_addressed') choiceStage = 'form';
              // Одна оценка за вход. Учитываем как адресованный разговор, без выдачи полномочий.
              const routed: typeof initial = !choice
                ? initial
                : {
                    route: null,
                    reason: 'assessment',
                    skipQuestionnaire: true,
                    assessment: {
                      kind: 'name',
                      mode: settings.responseMode,
                      otherAddress: false,
                      forwarded: false,
                    },
                  };
              if (choice) choiceStage = 'candidate';
              requireInput(
                [
                  'direct_message',
                  'mention',
                  'reply',
                  'assessment',
                  'name',
                  'service',
                  'disabled',
                  'silent',
                  'sender_bot',
                  'sender_unknown',
                  'invalid_input',
                  'not_addressed',
                  'forbidden',
                  'reply_unknown',
                  'reply_other',
                  'mention_flood',
                ].includes(routed.reason),
              );
              if (routed.route !== null) {
                requireInput(
                  ['direct_message', 'mention', 'reply', 'name'].includes(routed.route.kind) &&
                    ['normal', 'active'].includes(routed.route.mode) &&
                    typeof routed.route.isGroupChat === 'boolean' &&
                    routed.reason === routed.route.kind &&
                    (routed.route.voiceCommand === undefined ||
                      ['say', 'unavailable_reply'].includes(routed.route.voiceCommand)),
                );
              }
              if (routed.initiative !== undefined)
                requireInput(
                  routed.route === null &&
                    routed.reason === 'not_addressed' &&
                    ['help', 'free_mention', 'unanswered'].includes(routed.initiative),
                );
              if (routed.assessment)
                requireInput(
                  routed.route === null &&
                    routed.reason === 'assessment' &&
                    routed.assessment.mode === settings.responseMode &&
                    message.isGroupChat === true &&
                    message.senderBot === false &&
                    ['name', 'initiative'].includes(routed.assessment.kind) &&
                    (routed.assessment.kind !== 'initiative' ||
                      routed.assessment.mode === 'active'),
                );
              const invitation = routed.questionnaireInvitation;
              // Пересылка или неоднозначная адресация исчерпывает попытку изменения темы.
              // При восстановлении задания в журнале останется только текст без этих признаков.
              if (!message.isGroupChat && routed.blockTopicEdit)
                db.prepare('INSERT INTO topic_inputs VALUES(?)').run(snapshot.message.id);
              if (
                serviceInput ||
                routed.privateCommand === true ||
                (invitation && routed.route === null)
              ) {
                requireInput(
                  routed.route === null && (serviceInput || routed.reason === 'service'),
                );
                db.prepare(
                  "UPDATE messages SET purpose='service_notice' WHERE chat_id=? AND id=?",
                ).run(scope.chatId, snapshot.message.id);
              }
              if (routed.conversation || routed.privateSource) {
                requireInput(
                  !message.isGroupChat &&
                    message.role === 'user' &&
                    message.senderBot === false &&
                    message.userId === scope.chatId,
                );
                const id = snapshot.message.id;
                if (routed.conversation && routed.reason === 'service' && serviceInput) {
                  conversationResult = applyConversationCommand(
                    db,
                    scope,
                    id,
                    message.userId,
                    routed.conversation,
                    snapshot.receivedAt,
                  );
                } else if (routed.privateSource && routed.route && gate?.ordinary !== false) {
                  const source = routed.privateSource;
                  // Владелец может впервые выбрать помощника через подтверждённое уведомление шлюза.
                  // Оно не содержит материала для цитирования, прежних разговоров ещё нет.
                  const firstNotice =
                    source.assistantSelected &&
                    !source.unavailable &&
                    message.replyToMessageId &&
                    source.replyAuthor &&
                    source.replyAuthor !== scope.chatId &&
                    db
                      .prepare(
                        `SELECT 1 FROM private_context_heads h
                    WHERE chat_id=? AND generation=? AND highest=1 AND NOT EXISTS(
                    SELECT 1 FROM private_context_messages p WHERE p.chat_id=h.chat_id AND p.message_id<>?)`,
                      )
                      .get(scope.chatId, scope.generation, id);
                  if (
                    !firstNotice &&
                    (source.unavailable ||
                      (message.replyToMessageId &&
                        voiceId === undefined &&
                        !(
                          source.replyToBot &&
                          isPrivateCommandReply(
                            db,
                            scope,
                            id,
                            message.replyToMessageId,
                            snapshot.receivedAt,
                          )
                        ) &&
                        !switchPrivateReply(
                          db,
                          scope,
                          id,
                          message.replyToMessageId,
                          source.replyAuthor,
                        )))
                  ) {
                    conversationResult = {
                      kind: 'notice',
                      text: unverifiedOriginal,
                    };
                  } else if (
                    source.readReference &&
                    !message.replyToMessageId &&
                    voiceId === undefined
                  ) {
                    acknowledgeReference(db, id, message.text);
                  }
                  if (conversationResult) discardPrivateInput(db, id);
                }
                if (conversationResult) {
                  chosen = { route: null, reason: 'service' };
                  return false;
                }
              }
              if (
                !message.isGroupChat &&
                message.replyToMessageId &&
                message.role === 'user' &&
                message.senderBot === false &&
                gate?.ordinary !== false &&
                !serviceInput &&
                !routed.privateCommand &&
                !invitation &&
                routed.reason !== 'service' &&
                routed.reason !== 'forbidden'
              )
                linkTopicReply(db, scope, snapshot.message.id, message.replyToMessageId);
              const result: import('./queue-types').RoutedQueueDecision =
                gate?.ordinary === false && routed.route
                  ? { route: null, reason: 'silent' }
                  : routed;
              const route = result.route;
              if (route) {
                if (route.isGroupChat)
                  recordParticipantRequest(db, scope, snapshot.message.id, snapshot.receivedAt);
                addChatMetrics(db, scope, snapshot.receivedAt, 'requests', { requests: 1 });
              }
              if (
                routed.profileUpdate &&
                !invitation &&
                !(
                  route?.isGroupChat &&
                  message.isGroupChat &&
                  !routed.skipQuestionnaire &&
                  answerableAttempt(
                    db,
                    scope,
                    message.userId,
                    snapshot.message.id,
                    snapshot.receivedAt,
                  )
                )
              )
                rememberProfileUpdate(db, scope, snapshot.message.id, snapshot.receivedAt);
              if (responseRate && route?.isGroupChat) {
                const now = snapshot.receivedAt;
                const messageId = snapshot.message.id;
                const mention =
                  route.kind === 'mention'
                    ? admitMention(db, scope, messageId, responseRate, now)
                    : null;
                if (mention?.active || (!mention && activeMentionFlood(db, scope, now) !== null)) {
                  if (
                    mention?.opened &&
                    responseSlotAvailable(db, scope, responseRate.responsesPerMinute, now) &&
                    noticePeriodAvailable(db, scope, now)
                  ) {
                    floodNotice = {
                      messageId,
                      receivedAt: now,
                      route,
                      controlRevision: readChatControl(db, scope.chatId).responseRevision,
                    };
                  }
                  chosen = { reason: 'mention_flood', route: null };
                  addChatMetrics(
                    db,
                    scope,
                    now,
                    'requests',
                    { flood_denied: 1 },
                    now,
                    snapshot.message.id,
                  );
                  return false;
                }
              }
              const assessment = result.assessment;
              const saved =
                assessment &&
                gate?.ordinary !== false &&
                rememberGroupReplyAssessment(
                  db,
                  scope,
                  snapshot.message.id,
                  assessment,
                  snapshot.receivedAt,
                  lifecycle.assertScope(db, scope).revision,
                );
              if (saved && choice) {
                requireInput(
                  db
                    .prepare(
                      'UPDATE group_choices SET consumed=? WHERE question=? AND consumed IS NULL',
                    )
                    .run(snapshot.message.id, choice.question).changes === 1,
                );
                db.prepare(
                  'UPDATE group_reply_assessments SET followup_question=? WHERE message_id=?',
                ).run(choice.question, snapshot.message.id);
              }
              chosen = Object.freeze({
                reason: result.reason === 'assessment' && !saved ? 'not_addressed' : result.reason,
                route: route === null ? null : Object.freeze({ ...route }),
                ...(saved ? { assessment } : {}),
                ...(result.skipQuestionnaire ? { skipQuestionnaire: true as const } : {}),
                ...(gate?.ordinary !== false && result.questionnaireInvitation
                  ? { questionnaireInvitation: result.questionnaireInvitation }
                  : {}),
                ...(gate?.ordinary !== false && result.initiative
                  ? { initiative: result.initiative }
                  : {}),
              });
              if (!autonomous || !chosen.initiative) return chosen.route !== null;
              if (chosen.initiative !== 'unanswered') return true;
              if (
                snapshot.receivedAt < snapshot.message.timestamp + 300_000 &&
                Number.isSafeInteger(snapshot.message.timestamp + 300_000)
              ) {
                waitForQuestion(
                  db,
                  scope,
                  snapshot.message.id,
                  snapshot.message.timestamp,
                  lifecycle.assertScope(db, scope).revision,
                  readChatControl(db, scope.chatId).responseRevision,
                );
              }
              return false;
            },
            config,
            voiceId,
            () =>
              authorControl &&
              !!chosen?.route &&
              !chosen.questionnaireInvitation &&
              !isSaveSubmittedQuestionnaire(message.text),
          );
          const routed = chosen as import('./queue-types').RoutedQueueDecision | null;
          const route = routed?.route;
          if (admission.status === 'queue_full' && route) {
            addChatMetrics(
              db,
              scope,
              receivedAt,
              'requests',
              { queue_full: 1 },
              Date.now(),
              admission.messageId,
            );
            if (routed?.questionnaireInvitation?.status === 'answer')
              db.prepare("UPDATE messages SET purpose='service_notice' WHERE id=?").run(
                admission.messageId,
              );
          }
          if (admission.status === 'queued' && route) {
            const invitation = routed?.questionnaireInvitation;
            if (invitation?.status === 'answer') {
              requireInput(route.isGroupChat && message.isGroupChat === true);
              requireInput(
                acceptInvitationInput(
                  db,
                  scope,
                  message.userId,
                  invitation.receipt,
                  admission.messageId,
                  receivedAt,
                ),
              );
            } else if (!routed?.skipQuestionnaire) {
              const recap =
                message.replyToMessageId &&
                claimRecapInput(
                  db,
                  scope,
                  message.userId,
                  message.replyToMessageId,
                  admission.jobId,
                );
              if (!recap && route.isGroupChat && message.isGroupChat)
                acceptQuestionnaireInput(
                  db,
                  scope,
                  message.userId,
                  admission.messageId,
                  receivedAt,
                );
            }
            const revision = readChatControl(db, scope.chatId).responseRevision;
            db.prepare(
              'UPDATE queue_jobs SET route_kind=?,route_mode=?,route_group=?,control_revision=?,voice_command=? WHERE id=?',
            ).run(
              route.kind,
              route.mode,
              route.isGroupChat ? 1 : 0,
              revision,
              route.voiceCommand === 'unavailable_reply' ? 2 : route.voiceCommand ? 1 : 0,
              admission.jobId,
            );
            const questionnaireSave = isSaveSubmittedQuestionnaire(message.text);
            if (
              !questionnaireSave &&
              message.replyToMessageId &&
              !message.forwardedSources?.length &&
              !message.attachmentCount &&
              message.senderBot === false
            )
              linkTaskReply(db, scope, admission.jobId, Date.now());
            if (
              authorControl &&
              !questionnaireSave &&
              message.senderBot === false &&
              !message.forwardedSources?.length
            )
              holdAuthorWork(db, scope, admission.jobId, Date.now());
          }
          if (autonomous && admission.status === 'queued' && routed?.initiative) {
            db.prepare(
              `UPDATE queue_jobs SET route_mode='active',route_group=1,
              control_revision=?,initiative_cause=?,initiative_revision=? WHERE id=?`,
            ).run(
              readChatControl(db, scope.chatId).responseRevision,
              routed.initiative,
              lifecycle.assertScope(db, scope).revision,
              admission.jobId,
            );
          }
          return Object.freeze({
            admission,
            decision: chosen,
            ...(conversationResult && { conversationResult }),
            ...(floodNotice ? { floodNotice: Object.freeze(floodNotice) } : {}),
          });
        }),
      );
      if (message.isGroupChat && message.senderBot === false && !serviceInput)
        recordRouting(
          lifecycle,
          scope,
          result,
          traces.config().retentionDays,
          observedAt,
          choiceStage,
        );
      return result;
    },
    admit(
      token: string,
      scope: ConnectionScope,
      message: MessageInput,
      decision: QueueDecision,
      config: QueueConfig,
      voiceId?: number,
      canControl?: () => boolean,
    ): QueueAdmission {
      const snapshotMessage = { ...message };
      requireInput(typeof decision === 'function');
      return transaction(token, () =>
        lifecycle.transaction(scope, (db) => {
          requireInput(snapshotMessage.chatId === scope.chatId);
          const enabled = db
            .prepare('SELECT enabled FROM chats WHERE chat_id=?')
            .get(scope.chatId) as { enabled: number } | undefined;
          requireInput(enabled?.enabled !== 0);
          validateMessage(snapshotMessage);
          if (!acceptsHistoryInput(db, scope, snapshotMessage))
            return { status: 'history_unavailable' };
          const preparedAt =
            voiceId === undefined
              ? undefined
              : claimVoiceDecision(db, scope, voiceId, snapshotMessage);
          if (
            voiceId !== undefined &&
            (preparedAt === undefined || Date.now() - preparedAt >= config.maxQueueAgeMs)
          )
            return { status: 'duplicate', messageId: voiceId };
          const appended =
            voiceId === undefined
              ? messages.append(snapshotMessage)
              : { status: 'prepared', id: voiceId };
          if (appended.status === 'duplicate')
            return { status: 'duplicate', messageId: appended.id };
          if (
            voiceId === undefined &&
            snapshotMessage.isGroupChat &&
            snapshotMessage.role === 'user' &&
            snapshotMessage.senderBot === false
          )
            noteParticipantMessage(db, scope, snapshotMessage.userId, snapshotMessage.timestamp);
          const now = Date.now();
          const expires = (preparedAt ?? now) + config.maxQueueAgeMs;
          timestamp(expires);
          const snapshot = Object.freeze({
            message: Object.freeze(readMessage(db, scope.chatId, appended.id)!),
            receivedAt: now,
          });
          const result: unknown = decision(snapshot);
          if (result instanceof Promise) {
            void result.catch(() => {});
            throw new StorageError('invalid_input');
          }
          requireInput(typeof result === 'boolean');
          if (
            result &&
            snapshotMessage.role === 'user' &&
            snapshotMessage.replyToMessageId &&
            consumeLongClarification(db, scope, appended.id, now)
          )
            return { status: 'not_needed', messageId: appended.id };
          if (!result) return { status: 'not_needed', messageId: appended.id };
          // Проверяем наличие места до разбора. Освободившийся за время
          // выбора слот не превращает управляющий ход в обычное задание.
          const reserve = !canQueue(db, scope.chatId, config, now);
          if (
            reserve &&
            (!canControl?.() ||
              snapshotMessage.senderBot !== false ||
              snapshotMessage.forwardedSources?.length ||
              snapshotMessage.attachmentCount ||
              !canQueue(
                db,
                scope.chatId,
                {
                  ...config,
                  maxQueuedTotal: config.maxQueuedTotal + 2,
                  maxQueuedPerChat: config.maxQueuedPerChat + 2,
                },
                now,
              ))
          )
            return { status: 'queue_full', messageId: appended.id };
          initializeTurn(db, scope);
          const inserted = db
            .prepare(
              "INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,author_reserve) VALUES(?,?,?,?,?,'queued',?) RETURNING id",
            )
            .get(scope.chatId, scope.generation, appended.id, now, expires, Number(reserve)) as {
            id: number;
          };
          if (reserve) {
            holdAuthorWork(db, scope, inserted.id, now);
            if (
              !db.prepare('SELECT 1 FROM author_work_checks WHERE reply_job=?').get(inserted.id)
            ) {
              db.prepare('DELETE FROM queue_jobs WHERE id=?').run(inserted.id);
              return { status: 'queue_full', messageId: appended.id };
            }
          }
          return { status: 'queued', messageId: appended.id, jobId: inserted.id };
        }),
      );
    },
    pollCheckpoint(token: string, platform: string, stream: string) {
      return openPollCheckpoint((operation) => transaction(token, operation), platform, stream);
    },
    acquire(
      token: string,
      leaseMs: number,
      safetyMs: number,
      config?: import('../core/response-tracing/config').TraceConfig,
      report?: (event: import('../core/response-tracing/metrics').TraceEvent) => void,
      pausePlatform?: string,
    ) {
      requireInput(typeof token === 'string' && token.length > 0);
      timestamp(leaseMs);
      timestamp(safetyMs);
      return connection.run((db) =>
        db
          .transaction(() => {
            const now = Date.now();
            timestamp(now + leaseMs);
            const row = db
              .prepare('SELECT token,expires_at AS expires FROM queue_lease WHERE singleton=1')
              .get() as { token: string | null; expires: number };
            if (row.token !== null && row.expires > now) throw new StorageError('queue_owned');
            if (config) traces.configure(config);
            if (report) traces.observe(report);
            db.prepare(
              `INSERT INTO participant_activity_gaps(chat_id,generation,kind,started_at,ended_at)
              SELECT c.chat_id,c.generation,'offline',max(c.started_at,o.last_tick),?
              FROM participant_activity_collection c CROSS JOIN participant_observer_clock o
              WHERE max(c.started_at,o.last_tick)<?`,
            ).run(now, now);
            db.prepare(
              'UPDATE queue_lease SET token=?,expires_at=?,safety_ms=? WHERE singleton=1',
            ).run(token, now + leaseMs, safetyMs);
            if (retentionMs !== undefined) applyHistoryRetention(db, retentionMs, now);
            const prefix = pausePlatform === undefined ? null : `${pausePlatform}:`;
            maintainLongTasks(db, now);
            // Потерянный исход оплачиваемого вызова не разрешает повтор.
            db.exec(`UPDATE long_tasks SET state='blocked' WHERE pending_calls>0;
              UPDATE queue_jobs SET state='queued',owner=NULL,outcome=NULL WHERE state='running'
                AND id IN (SELECT job_id FROM long_tasks);
              UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id IN
                (SELECT job_id FROM long_tasks JOIN queue_jobs ON id=job_id WHERE queue_jobs.state='queued')`);
            restoreAutonomousQuota(db, prefix);
            recoverResponseRate(db, prefix);
            db.prepare(
              "UPDATE cabinet_control_requests SET outcome='unknown' WHERE outcome='working' AND (? IS NULL OR substr(chat_id,1,length(?))=?)",
            ).run(prefix, prefix, prefix);
            db.prepare(
              "UPDATE chat_restrictions SET outcome='unknown' WHERE outcome='pending' AND (? IS NULL OR substr(chat_id,1,length(?))=?)",
            ).run(prefix, prefix, prefix);
            recoverMeasuredPublications(db, now);
            if (pausePlatform !== undefined)
              lifecycle.pauseActivePlatform(db, pausePlatform, 'startup');
            db.exec(`UPDATE chat_summaries SET claim=NULL, claimed_until=0,recap_job_id=NULL WHERE recap_job_id IS NOT NULL;
              UPDATE queue_jobs SET state='queued',outcome=NULL,owner=NULL
              WHERE (state='running' OR (state='terminal' AND outcome='completed' AND id IN (SELECT job_id FROM recap_requests WHERE publishing=1)))
              AND id IN (SELECT job_id FROM recap_requests);
              UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id IN
              (SELECT job_id FROM recap_requests JOIN queue_jobs ON id=job_id WHERE state='queued')`);
            db.prepare(
              `UPDATE queue_jobs SET state='queued',outcome=NULL,owner=NULL,
              expires_at=CASE WHEN expires_at<=@now THEN @now+30000 ELSE expires_at END
              WHERE id IN (SELECT job_id FROM speech_jobs WHERE confirmed=0)
              AND (state='running' OR (state='terminal' AND outcome IN ('completed','interrupted')))
              AND (expires_at>@now OR id IN (SELECT job_id FROM speech_jobs WHERE attempted_at IS NOT NULL))
              AND (@prefix IS NULL OR substr(chat_id,1,length(@prefix))=@prefix)
              AND NOT (state='terminal' AND outcome='completed' AND id IN
                (SELECT job_id FROM speech_jobs WHERE attachment IS NULL))`,
            ).run({ prefix, now });
            db.exec(`UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id IN
              (SELECT job_id FROM speech_jobs JOIN queue_jobs ON id=job_id WHERE state='queued')`);
            db.prepare(
              `UPDATE queue_jobs SET state='queued',outcome=NULL,owner=NULL
              WHERE id IN (SELECT job_id FROM document_requests WHERE expires_at>@now
                AND (queue_jobs.state='running' OR (queue_jobs.state='terminal'
                AND queue_jobs.outcome='completed' AND document_requests.result_text IS NOT NULL)))
              AND (@prefix IS NULL OR substr(chat_id,1,length(@prefix))=@prefix)`,
            ).run({ now, prefix });
            db.exec(`UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id IN
              (SELECT job_id FROM document_requests JOIN queue_jobs ON id=job_id WHERE state='queued')`);
            db.prepare(
              `UPDATE queue_jobs SET state='queued',outcome=NULL,owner=NULL
              WHERE id IN (SELECT job_id FROM image_generation_requests WHERE standalone=1 AND expires_at>@now
                AND (queue_jobs.state='running' OR (queue_jobs.state='terminal'
                AND queue_jobs.outcome='completed' AND image_generation_requests.publishing=1)))
              AND (@prefix IS NULL OR substr(chat_id,1,length(@prefix))=@prefix)`,
            ).run({ now, prefix });
            db.exec(`UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id IN
              (SELECT job_id FROM image_generation_requests JOIN queue_jobs ON id=job_id WHERE state='queued')`);
            const resumedPhotos = db
              .prepare(
                `UPDATE queue_jobs SET state='queued',owner=NULL,outcome=NULL,expires_at=max(expires_at,@now+30000)
              WHERE id IN (SELECT job_id FROM pending_web_photos WHERE expires_at>@now AND attempts<1)
              AND (state='running' OR (state='terminal' AND outcome IN ('completed','interrupted')))
              AND (@prefix IS NULL OR substr(chat_id,1,length(@prefix))=@prefix)
              RETURNING id`,
              )
              .pluck()
              .all({ now, prefix });
            if (resumedPhotos.length) {
              const resumed = JSON.stringify(resumedPhotos);
              db.prepare(
                `UPDATE response_traces SET finished_at=NULL,outcome=NULL
                WHERE job_id IN (SELECT value FROM json_each(?))`,
              ).run(resumed);
              db.prepare(
                `UPDATE pending_web_photos SET attempts=attempts+1
                WHERE job_id IN (SELECT value FROM json_each(?))`,
              ).run(resumed);
            }
            const running = db
              .prepare(
                `SELECT id,chat_id AS chatId,generation,message_id AS messageId,received_at AS receivedAt,
                 route_kind AS routeKind FROM queue_jobs WHERE state='running'`,
              )
              .all() as {
              id: number;
              chatId: ConnectionScope['chatId'];
              generation: number;
              messageId: number;
              receivedAt: number;
              routeKind: DirectRoute['kind'] | null;
            }[];
            for (const row of running) {
              if (row.routeKind)
                addChatMetrics(
                  db,
                  row,
                  row.receivedAt,
                  'requests',
                  { interrupted: 1 },
                  now,
                  row.messageId,
                );
              const exists = db
                .prepare('SELECT payload FROM response_traces WHERE job_id=?')
                .get(row.id) as { payload: string } | undefined;
              if (!exists) {
                startTrace(
                  db,
                  { ...row, scope: row as unknown as ConnectionScope, route: null },
                  traces.config(),
                  now,
                );
                db.prepare('UPDATE response_traces SET payload=? WHERE job_id=?').run(
                  encodeTrace(
                    {
                      ...initialTrace(),
                      model: { name: null, invoked: 'possible' },
                      summary: null,
                      degraded: true,
                      degradation: 'legacy_metadata_missing',
                    },
                    traces.config().maxRecordBytes,
                  ),
                  row.id,
                );
              }
            }
            const open = db
              .prepare(
                `SELECT job_id,payload FROM response_traces WHERE finished_at IS NULL
                 AND job_id NOT IN (SELECT job_id FROM long_tasks JOIN queue_jobs ON id=job_id WHERE queue_jobs.state='queued')
                 AND job_id NOT IN (SELECT job_id FROM recap_requests)
                 AND job_id NOT IN (SELECT job_id FROM speech_jobs JOIN queue_jobs ON id=job_id WHERE state='queued')
                 AND job_id NOT IN (SELECT job_id FROM document_requests JOIN queue_jobs ON id=job_id WHERE state='queued')
                 AND job_id NOT IN (SELECT job_id FROM image_generation_requests JOIN queue_jobs ON id=job_id WHERE state='queued')
                 AND job_id NOT IN (SELECT job_id FROM pending_web_photos JOIN queue_jobs ON id=job_id WHERE state='queued')`,
              )
              .all() as { job_id: number; payload: string }[];
            for (const row of open) {
              const payload = JSON.parse(row.payload) as TracePayload;
              db.prepare(
                "UPDATE response_traces SET finished_at=max(started_at,?),outcome='interrupted',payload=? WHERE job_id=?",
              ).run(
                now,
                encodeTrace(
                  {
                    ...payload,
                    resultKind: 'interrupted',
                    publication: {
                      rowId: 'silent_outcome',
                      tableVersion: 1,
                      reaction: 'silence',
                      status: 'suppressed',
                      reason: 'guard',
                    },
                  },
                  traces.config().maxRecordBytes,
                ),
                row.job_id,
              );
            }
            if (retentionMs === undefined) {
              pruneRouting(db, now);
              pruneActivity(db, now);
            }
            if (retentionMs === undefined)
              db.prepare(
                'DELETE FROM response_traces WHERE job_id IN (SELECT job_id FROM response_traces WHERE expires_at<=? AND finished_at IS NOT NULL LIMIT 100)',
              ).run(now);
            db.prepare(
              "DELETE FROM chat_metrics_job_events WHERE job_id IN (SELECT id FROM queue_jobs WHERE state='running')",
            ).run();
            const recovered = db
              .prepare(
                "UPDATE queue_jobs SET state='terminal',outcome='interrupted',owner=NULL WHERE state='running'",
              )
              .run().changes;
            owned(db, token);
            return recovered;
          })
          .immediate(),
      );
    },
    pruneHistory(token: string) {
      if (retentionMs === undefined) return false;
      const now = Date.now();
      const activityDeleted = transaction(token, (db) => pruneActivity(db, now));
      const reasonsDeleted = transaction(token, (db) => pruneRouting(db, now));
      const tracesDeleted = transaction(
        token,
        (db) =>
          db
            .prepare(
              `DELETE FROM response_traces WHERE job_id IN (
        SELECT job_id FROM response_traces WHERE expires_at<=? AND finished_at IS NOT NULL LIMIT 100)`,
            )
            .run(now).changes,
      );
      return (
        transaction(token, (db) => pruneHistoryMessages(db, retentionMs, now)) ||
        activityDeleted === 100 ||
        reasonsDeleted === 100 ||
        tracesDeleted === 100
      );
    },
    renew(token: string, leaseMs: number) {
      return transaction(token, (db) => {
        const expires = Date.now() + leaseMs;
        timestamp(expires);
        db.prepare('UPDATE queue_lease SET expires_at=? WHERE singleton=1').run(expires);
        return expires;
      });
    },
    release(token: string) {
      return connection.run((db) =>
        db
          .transaction(() => {
            owned(db, token);
            db.prepare(
              'UPDATE queue_lease SET token=NULL,expires_at=0,safety_ms=0 WHERE singleton=1',
            ).run();
          })
          .immediate(),
      );
    },
    check(token: string) {
      return connection.run((db) => owned(db, token));
    },
    llmRecovery(token: string, settings: LlmRecoverySettings) {
      return createLlmRecoveryStore((fn) => transaction(token, fn), token, settings);
    },
    depth(token: string) {
      return transaction(token, (db) => ({
        depthQueued: (
          db
            .prepare(
              "SELECT count(*) AS n FROM queue_jobs WHERE state='queued' AND id NOT IN (SELECT job_id FROM author_work_pauses) AND id NOT IN (SELECT job_id FROM long_tasks WHERE state NOT IN ('active','ready') OR wake_at>?)",
            )
            .get(Date.now()) as {
            n: number;
          }
        ).n,
        depthRunning: (
          db.prepare("SELECT count(*) AS n FROM queue_jobs WHERE state='running'").get() as {
            n: number;
          }
        ).n,
      }));
    },
    expire(token: string) {
      return transaction(token, (db) => {
        const now = Date.now();
        maintainLongTasks(db, now);
        db.prepare('DELETE FROM document_requests WHERE expires_at<=?').run(now);
        db.prepare('DELETE FROM pending_web_photos WHERE expires_at<=?').run(now);
        pruneDocumentQuota(db, now);
        const imageCutoff = now - imageBudgetWindowMs;
        db.prepare('DELETE FROM questionnaire_picture_choices WHERE expires_at<=?').run(now);
        db.prepare('DELETE FROM drawing_archive_gaps WHERE created_at<=?').run(now - 2592000000);
        db.prepare(
          'DELETE FROM drawing_archive WHERE id IN (SELECT id FROM drawing_archive WHERE expires_at<=? ORDER BY expires_at LIMIT 16)',
        ).run(now);
        db.prepare('DELETE FROM image_generation_requests WHERE expires_at<=?').run(now);
        db.prepare(
          `DELETE FROM image_generation_attempts WHERE id IN (SELECT id
          FROM image_generation_attempts WHERE held_at<=? AND coalesce(attempted_at,held_at)<=? LIMIT 250)`,
        ).run(imageCutoff, imageCutoff);
        const rows = db
          .prepare(
            `UPDATE queue_jobs SET state='terminal',outcome='expired' WHERE state='queued' AND expires_at<=? AND id NOT IN (SELECT job_id FROM long_tasks UNION ALL SELECT job_id FROM recap_requests UNION ALL SELECT job_id FROM document_requests UNION ALL SELECT job_id FROM image_generation_requests WHERE standalone=1)
             RETURNING message_id AS messageId,chat_id AS chatId,generation,route_kind AS routeKind,
             received_at AS receivedAt,expires_at AS expiresAt`,
          )
          .all(now) as (import('../contracts/chat-metrics').MetricsScope & {
          messageId: number;
          routeKind: DirectRoute['kind'] | null;
          receivedAt: number;
          expiresAt: number;
        })[];
        for (const row of rows)
          if (row.routeKind)
            addChatMetrics(
              db,
              row,
              row.receivedAt,
              'requests',
              {
                expired: 1,
                wait_count: 1,
                wait_ms: row.expiresAt - row.receivedAt,
              },
              now,
              row.messageId,
            );
        return rows.map((row) => Math.max(0, now - row.receivedAt));
      });
    },
    promoteQuestions(token: string, config: QueueConfig, platform?: string, now = Date.now()) {
      transaction(token, (db) => {
        for (const pending of dueQuestions(db, now, platform)) {
          const scope = lifecycle.restore(pending);
          const route = initiativeRoute('unanswered');
          const state = readChatControl(db, scope.chatId);
          const stale =
            lifecycle.assertScope(db, scope).revision !== pending.revision ||
            state.responseRevision !== pending.controlRevision;
          const answer =
            pending.expiresAt <= now
              ? { denial: 'initiative_expired' as const }
              : stale
                ? { denial: 'initiative_mode' as const }
                : questionEvidence(db, scope.chatId, pending.messageId, now);
          const evidence = 'id' in answer ? answer.id : undefined;
          const denial =
            'denial' in answer
              ? answer.denial
              : initiativeDenial(db, scope.chatId, pending.messageId, evidence, true, now);
          if (!denial && !canQueue(db, scope.chatId, config, now)) continue;
          if (!denial) initializeTurn(db, scope);
          const job = db
            .prepare(
              `INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,
            state,outcome,route_mode,route_group,control_revision,initiative_cause,initiative_evidence,initiative_revision)
            VALUES(?,?,?,?,?,?,?,'active',1,?,'unanswered',?,?) RETURNING id`,
            )
            .get(
              scope.chatId,
              scope.generation,
              pending.messageId,
              now,
              Math.max(now, Math.min(now + config.maxQueueAgeMs, pending.expiresAt)),
              denial ? 'terminal' : 'queued',
              denial ? 'interrupted' : null,
              pending.controlRevision,
              evidence ?? null,
              pending.revision,
            ) as { id: number };
          if (denial) {
            const trace = initialTrace(route);
            const settings = traces.config();
            startTrace(
              db,
              { id: job.id, scope, route, messageId: pending.messageId, receivedAt: now },
              settings,
              now,
            );
            db.prepare(
              "UPDATE response_traces SET finished_at=?,outcome='interrupted',payload=? WHERE job_id=?",
            ).run(
              now,
              encodeTrace(
                {
                  ...trace,
                  resultKind: 'interrupted',
                  publication: { ...trace.publication, status: 'suppressed', reason: denial },
                },
                settings.maxRecordBytes,
              ),
              job.id,
            );
          }
          removeWaitingQuestion(db, pending.messageId);
        }
      });
    },
    promoteGroupReply(
      token: string,
      scope: ConnectionScope,
      messageId: number,
      config: QueueConfig,
      now = Date.now(),
    ) {
      return transaction(token, (db) => {
        const row = readGroupReplyAssessment(db, scope, messageId);
        if (row?.state !== 'approved') return 'closed';
        const current = groupReplyAssessmentCurrent(db, scope, row, now);
        const initiative = row.kind === 'initiative';
        // У принятого обращения общий срок очереди. Инициатива устаревает вместе с оценкой.
        const expiresAt = initiative
          ? Math.min(row.expiresAt, now + config.maxQueueAgeMs)
          : row.receivedAt + config.maxQueueAgeMs;
        timestamp(expiresAt);
        if (
          !current ||
          expiresAt <= now ||
          (initiative &&
            (!groupReplyInitiativeCurrent(db, scope, row) ||
              groupInitiativeDenial(db, scope, messageId, row.frontier, now)))
        ) {
          db.prepare(
            `UPDATE group_reply_assessments SET state='finished',outcome=?
            WHERE message_id=? AND state='approved'`,
          ).run(row.expiresAt <= now || expiresAt <= now ? 'expired' : 'cancelled', messageId);
          return 'closed';
        }
        if (!canQueue(db, scope.chatId, config, now)) return 'full';
        initializeTurn(db, scope);
        const queued = db
          .prepare(
            `INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,
          route_kind,route_mode,route_group,control_revision,initiative_revision,group_reply_assessment)
          VALUES(?,?,?,?,?,'queued',?,?,1,?,?,?)`,
          )
          .run(
            scope.chatId,
            scope.generation,
            messageId,
            row.receivedAt,
            expiresAt,
            initiative ? null : 'name',
            row.mode,
            row.controlRevision,
            initiative ? current.revision : null,
            row.kind,
          );
        db.prepare(
          `UPDATE group_reply_assessments SET state='queued',revision=?,resume_allowed=0
          WHERE message_id=? AND state='approved'`,
        ).run(current.revision, messageId);
        if (!initiative) {
          holdAuthorWork(db, scope, Number(queued.lastInsertRowid), now);
          recordParticipantRequest(db, scope, messageId, row.receivedAt);
          addChatMetrics(db, scope, row.receivedAt, 'requests', { requests: 1 }, now);
        }
        return 'queued';
      });
    },
    awaitingAuthor(token: string, work: QueueWork) {
      return transaction(
        token,
        (db) => !!db.prepare('SELECT 1 FROM author_work_checks WHERE job_id=?').get(work.id),
      );
    },
    take(
      token: string,
      excluded: readonly string[] = [],
      platform?: string,
      priorityOnly = false,
      allowProbe = false,
    ): QueueWork | null {
      return transaction(token, (db) => {
        if (
          priorityOnly &&
          !allowProbe &&
          !db.prepare('SELECT 1 FROM author_work_checks LIMIT 1').get()
        )
          return null;
        const now = Date.now();
        // Чужой обычный вопрос ждёт своей очереди без списания квоты.
        // При ответе на работу и при наличии плана можно сразу выяснить
        // намерение. Право увидеть или изменить работу проверяется отдельно.
        const prefix = platform === undefined ? null : platform + ':';
        const row = db
          .prepare(
            `SELECT j.id,j.chat_id AS chatId,j.generation,j.message_id AS messageId,j.received_at AS receivedAt,j.route_kind AS routeKind,j.route_mode AS routeMode,j.route_group AS routeGroup,j.control_revision AS controlRevision,j.author_revision AS authorRevision,
          j.initiative_cause AS initiativeCause,j.initiative_evidence AS evidenceId,coalesce(lt.expires_at,j.expires_at) AS expiresAt,lt.turns AS longTurn,
          (EXISTS(SELECT 1 FROM author_work_checks WHERE reply_job=j.id)
           OR (?=1 AND j.author_reserve=0 AND lt.job_id IS NULL AND j.route_kind IS NOT NULL AND j.route_kind<>'initiative'
             AND ir.job_id IS NULL AND dr.job_id IS NULL AND rr.job_id IS NULL
             AND NOT EXISTS(SELECT 1 FROM questionnaire_inputs WHERE message_id=j.message_id)
             AND NOT EXISTS(SELECT 1 FROM messages WHERE id=j.message_id AND is_questionnaire_save(text))
             AND NOT EXISTS(SELECT 1 FROM task_choices WHERE job_id=j.id)
             AND EXISTS(SELECT 1 FROM queue_jobs busy
               JOIN messages origin ON origin.id=busy.message_id
               JOIN messages question ON question.id=j.message_id
               WHERE busy.state='running' AND busy.chat_id=j.chat_id
               AND busy.generation=j.generation AND busy.id<j.id
               AND ((origin.user_id=question.user_id AND question.reply_to_message_id IS NULL)
                 OR origin.platform_message_id=question.reply_to_message_id
                 OR EXISTS(SELECT 1 FROM long_tasks current_task WHERE current_task.job_id=busy.id
                    AND (question.reply_to_message_id IS NULL OR question.reply_to_message_id=current_task.plan_message)))))) AS authorCheck,
          j.author_reserve AS authorReserve,rr.job_id IS NOT NULL AS resumingRecap,
          (lt.clarification_id IS NULL AND json_extract(lt.plan,'$.standalone')=1) AS standaloneTask,
          j.group_reply_assessment AS assessment,j.voice_command AS voiceCommand
          FROM queue_jobs j JOIN chat_connections c ON c.chat_id=j.chat_id AND c.generation=j.generation
          LEFT JOIN chats s ON s.chat_id=j.chat_id LEFT JOIN queue_turns t ON t.chat_id=j.chat_id
          LEFT JOIN recap_requests rr ON rr.job_id=j.id
          LEFT JOIN long_tasks lt ON lt.job_id=j.id
          LEFT JOIN document_requests dr ON dr.job_id=j.id AND dr.expires_at>?
          LEFT JOIN image_generation_requests ir ON ir.job_id=j.id AND ir.standalone=1 AND ir.expires_at>?
          WHERE j.state='queued' AND NOT EXISTS(SELECT 1 FROM author_work_pauses WHERE job_id=j.id) AND (lt.job_id IS NULL OR
            (lt.state IN ('active','ready') AND lt.wake_at<=? AND lt.expires_at>? AND lt.pending_calls=0 AND NOT EXISTS(SELECT 1 FROM long_task_edits WHERE job_id=j.id)))
            AND (lt.job_id IS NOT NULL OR j.expires_at>? OR rr.job_id IS NOT NULL OR dr.job_id IS NOT NULL OR ir.job_id IS NOT NULL) AND c.state='active' AND coalesce(s.enabled,1)=1
          AND (? IS NULL OR substr(j.chat_id,1,length(?))=?)
          AND NOT EXISTS(SELECT 1 FROM author_work_checks WHERE job_id=j.id)
          AND ((?=1 AND authorCheck AND NOT EXISTS (
            SELECT 1 FROM author_work_checks x JOIN queue_jobs r ON r.id=x.reply_job
            WHERE r.chat_id=j.chat_id AND r.id<j.id AND r.state IN ('running','queued')))
          OR (?=0 AND NOT EXISTS(SELECT 1 FROM queue_jobs r WHERE r.chat_id=j.chat_id AND r.state='running')
          AND j.chat_id NOT IN (SELECT value FROM json_each(?))))
          ORDER BY coalesce(t.served,0),coalesce(nullif(rr.turn_after,0),nullif(dr.turn_after,0),nullif(lt.turn_after,0),j.id),j.id LIMIT 1`,
          )
          .get(
            Number(priorityOnly && allowProbe),
            now,
            now,
            now,
            now,
            now,
            prefix,
            prefix,
            prefix,
            Number(priorityOnly),
            Number(priorityOnly),
            JSON.stringify(excluded),
          ) as
          | {
              authorCheck: number;
              authorReserve: number;
              resumingRecap: number;
              authorRevision: number;
              longTurn: number | null;
              standaloneTask: number | null;
              routeKind: DirectRoute['kind'] | null;
              routeMode: RouteMetadata['mode'] | null;
              routeGroup: number | null;
              voiceCommand: number;
              controlRevision: number;
              id: number;
              chatId: ConnectionScope['chatId'];
              generation: number;
              messageId: number;
              receivedAt: number;
              initiativeCause: InitiativeCause | null;
              assessment: 'name' | 'initiative' | null;
              evidenceId: number | null;
              expiresAt: number;
            }
          | undefined;
        if (!row) return null;
        const scope = lifecycle.restore(row);
        bindPrivateWork(db, scope, row.messageId);
        db.prepare("UPDATE queue_jobs SET state='running',owner=?,author_probe=? WHERE id=?").run(
          token,
          row.authorCheck,
          row.id,
        );
        enterWork(db, row.id, now);
        const existingTrace = db
          .prepare('SELECT payload FROM response_traces WHERE job_id=?')
          .pluck()
          .get(row.id);
        const assessment = row.assessment
          ? readGroupReplyAssessment(db, scope, row.messageId)
          : undefined;
        const followupQuestionId = assessment?.followupQuestionId;
        const work = Object.freeze({
          ...(followupQuestionId && { followupQuestionId }),
          ...(assessment?.latencyMs != null && { assessmentMs: assessment.latencyMs }),
          ...(typeof existingTrace === 'string' && {
            previousTrace: JSON.parse(existingTrace) as TracePayload,
          }),
          id: row.id,
          ...(row.authorRevision && { authorRevision: row.authorRevision }),
          ...(row.authorCheck && { authorCheck: true as const }),
          ...(row.authorReserve && { authorReserve: true as const }),
          ...(row.resumingRecap && { resumingRecap: true as const }),
          ...(existingTrace && row.longTurn == null ? { resumedRequest: true as const } : {}),
          ...(row.longTurn != null && { longTurn: row.longTurn }),
          ...(row.standaloneTask === 1 && { standaloneTask: true as const }),
          scope,
          messageId: row.messageId,
          receivedAt: row.receivedAt,
          route:
            row.initiativeCause || row.assessment === 'initiative'
              ? Object.freeze(initiativeRoute(row.initiativeCause ?? 'group_reply_gate'))
              : row.routeKind && row.routeMode && row.routeGroup !== null
                ? Object.freeze({
                    kind: row.routeKind,
                    mode: row.routeMode,
                    isGroupChat: row.routeGroup === 1,
                    ...(row.voiceCommand
                      ? {
                          voiceCommand:
                            row.voiceCommand === 2
                              ? ('unavailable_reply' as const)
                              : ('say' as const),
                        }
                      : {}),
                  })
                : null,
          controlRevision: row.controlRevision,
          expiresAt: row.expiresAt,
          ...(row.evidenceId === null ? {} : { initiativeEvidenceId: row.evidenceId }),
          ...(row.assessment === null ? {} : { groupReplyAssessment: row.assessment }),
        });
        runningRevisions.set(work, lifecycle.assertScope(db, scope).revision);
        if (!existingTrace && work.route && work.route.kind !== 'initiative')
          addChatMetrics(
            db,
            scope,
            work.receivedAt,
            'requests',
            {
              wait_count: 1,
              wait_ms: Math.max(0, now - work.receivedAt),
            },
            now,
            work.messageId,
          );
        if (!existingTrace) startTrace(db, work, traces.config());
        return work;
      });
    },
    resumeImage(token: string, work: QueueWork) {
      return transaction(token, (db) => {
        if (
          !running(db, token, work) ||
          !db
            .prepare(
              `SELECT 1 FROM image_generation_requests
          WHERE job_id=? AND standalone=1 AND expires_at>?`,
            )
            .get(work.id, Date.now())
        )
          return false;
        db.prepare("UPDATE queue_jobs SET state='queued',owner=NULL WHERE id=?").run(work.id);
        turn(db, work.scope);
        return true;
      });
    },
    continueImagePublication(token: string, work: QueueWork) {
      return transaction(token, (db) => {
        const changed =
          this.publicationValid(token, work) &&
          db
            .prepare(
              `UPDATE image_generation_requests SET publication_retries=publication_retries+1
            WHERE job_id=? AND standalone=1 AND publishing=1 AND expires_at>? AND publication_retries<1`,
            )
            .run(work.id, Date.now()).changes;
        if (!changed) {
          if (
            db
              .prepare('DELETE FROM image_generation_requests WHERE job_id=? AND standalone=1')
              .run(work.id).changes
          )
            finishMeasuredPublication(db, work.scope, work.id, 'unknown');
          return false;
        }
        db.prepare("UPDATE queue_jobs SET state='queued',outcome=NULL,owner=NULL WHERE id=?").run(
          work.id,
        );
        db.prepare('UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id=?').run(
          work.id,
        );
        return true;
      });
    },
    resumeLongTask(token: string, work: QueueWork, trace?: TracePayload) {
      return transaction(token, (db) => {
        if (!running(db, token, work)) return false;
        const changed = db
          .prepare(
            `UPDATE long_tasks SET turns=turns+1,
          state=CASE WHEN pending_calls>0 THEN 'blocked' ELSE state END,
          turn_after=max((SELECT max(id) FROM queue_jobs),(SELECT max(turn_after) FROM long_tasks))+1
          WHERE job_id=? AND expires_at>?`,
          )
          .run(work.id, Date.now());
        if (!changed.changes) return false;
        // Итог этапа и возврат в очередь переживают перезапуск вместе.
        if (trace) this.progress(token, work, trace);
        db.prepare("UPDATE queue_jobs SET state='queued',owner=NULL WHERE id=?").run(work.id);
        turn(db, work.scope);
        return true;
      });
    },
    resumeDocument(token: string, work: QueueWork) {
      return transaction(token, (db) => {
        if (!running(db, token, work)) return false;
        const changed = db
          .prepare(
            `UPDATE document_requests SET turn_after=
          max((SELECT max(id) FROM queue_jobs),(SELECT max(turn_after) FROM document_requests))+1
          WHERE job_id=? AND expires_at>?`,
          )
          .run(work.id, Date.now());
        if (!changed.changes) return false;
        db.prepare("UPDATE queue_jobs SET state='queued',owner=NULL WHERE id=?").run(work.id);
        turn(db, work.scope);
        return true;
      });
    },
    continueDocumentPublication(token: string, work: QueueWork) {
      return transaction(token, (db) => {
        // Потерявший допуск загрузчик не удаляет файл из уже возвращённого задания.
        if (
          db
            .prepare(
              `SELECT 1 FROM queue_jobs q JOIN document_requests d ON d.job_id=q.id
          WHERE q.id=? AND q.chat_id=? AND q.generation=? AND q.state='queued'
           AND d.fingerprint LIKE 'answer:%' AND d.attempted_at IS NULL AND d.receipt IS NULL`,
            )
            .get(work.id, work.scope.chatId, work.scope.generation)
        )
          return true;
        const changed =
          this.publicationValid(token, work) &&
          db
            .prepare(
              `UPDATE document_requests
          SET publication_retries=publication_retries+1,turn_after=(SELECT max(id)+1 FROM queue_jobs)
          WHERE job_id=? AND result_text IS NOT NULL AND publication_retries<1 AND expires_at>?`,
            )
            .run(work.id, Date.now()).changes;
        if (!changed) {
          if (db.prepare('DELETE FROM document_requests WHERE job_id=?').run(work.id).changes)
            finishMeasuredPublication(db, work.scope, work.id, 'unknown');
          return false;
        }
        db.prepare("UPDATE queue_jobs SET state='queued',outcome=NULL,owner=NULL WHERE id=?").run(
          work.id,
        );
        db.prepare('UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id=?').run(
          work.id,
        );
        return true;
      });
    },
    resumeRecap(token: string, work: QueueWork) {
      return transaction(token, (db) => {
        if (!running(db, token, work)) return false;
        const changed = db
          .prepare(
            'UPDATE recap_requests SET turn_after=max((SELECT max(id) FROM queue_jobs),(SELECT max(turn_after) FROM recap_requests))+1 WHERE job_id=?',
          )
          .run(work.id);
        if (!changed.changes) return false;
        db.prepare(
          'UPDATE chat_summaries SET claim=NULL,claimed_until=0,recap_job_id=NULL WHERE recap_job_id=?',
        ).run(work.id);
        db.prepare("UPDATE queue_jobs SET state='queued',owner=NULL WHERE id=?").run(work.id);
        turn(db, work.scope);
        return true;
      });
    },
    valid(token: string, work: QueueWork, originalOnly = false): boolean {
      return transaction(token, (db) => running(db, token, work, originalOnly));
    },
    checkInitiative(
      token: string,
      work: QueueWork,
      limits: ChatLimits | undefined,
      responseRate: ResponseRateConfig | undefined,
    ) {
      return transaction(token, (db) =>
        beforeInitiative(db, work, limits, responseRate, Date.now()),
      );
    },
    checkInitiativePublication(token: string, work: QueueWork) {
      return transaction(token, (db) => currentInitiative(db, work, Date.now()));
    },
    checkRequestQuota(token: string, work: QueueWork, limits: ChatLimits) {
      return transaction(token, (db) => {
        if (!running(db, token, work)) return false;
        const quota = checkRequestQuota(db, work, limits, Date.now());
        return typeof quota === 'object' ? true : quota;
      });
    },
    reserveDocumentQuota(token: string, work: QueueWork) {
      return transaction(token, (db) =>
        running(db, token, work)
          ? reserveDocumentQuota(db, work, Date.now())
          : ({ kind: 'unavailable' } as const),
      );
    },
    startDocumentProcessing(token: string, work: QueueWork, limits: ChatLimits | undefined) {
      return transaction(token, (db) => {
        const now = Date.now();
        if (!running(db, token, work) || !canStartDocumentProcessing(db, work, now)) return false;
        const quota = limits ? admitRequestQuota(db, work, limits, now) : true;
        if (quota === false || quota === 'quota_exhausted') return quota;
        startDocumentProcessing(db, work, now);
        return true;
      });
    },
    releaseDocumentQuota(token: string, work: QueueWork) {
      transaction(token, (db) => releaseDocumentQuota(db, work));
    },
    tagAttempt(token: string, work: QueueWork, key: string, kind: 'image' | 'web') {
      transaction(token, (db) => {
        if (running(db, token, work)) tagModelAttempt(db, work.scope, key, kind);
      });
    },
    beginTool(token: string, work: QueueWork, actor: ToolActor, name: string) {
      return transaction(token, (db) =>
        running(db, token, work)
          ? beginToolActivity(db, work.id, actor, name, Date.now())
          : undefined,
      );
    },
    finishTool(token: string, work: QueueWork, id: number, outcome: ToolOutcome) {
      transaction(token, (db) => {
        if (running(db, token, work)) finishToolActivity(db, work.id, id, outcome);
      });
    },
    recordMediaActivity(
      token: string,
      work: QueueWork,
      event: MediaActivity,
      stableKey?: string,
      edit = false,
    ) {
      return transaction(token, (db) => {
        if (!running(db, token, work)) return false;
        const now = Date.now();
        // Заказ и место слайда переживают возобновление задания после очистки его временных событий.
        if (stableKey) {
          const source =
            event.source === 'attachment' || event.source === 'internet'
              ? event.source
              : 'generated';
          if (!rememberMediaAsset(db, work.scope, work.id, stableKey, source, 1, now)) return false;
        }
        mediaActivity(db, work.id, event, now, edit);
        if (event.operation !== 'image_result' && event.operation !== 'image_attempt')
          writeMediaBucket(db, work.scope, now, event);
        return true;
      });
    },
    recordMedia(token: string, work: QueueWork, kind: 'image' | 'web') {
      transaction(token, (db) => {
        if (running(db, token, work)) markMediaRequest(db, work, kind);
      });
    },
    recordMetric(token: string, work: QueueWork, event: JobMetricEvent, ordinal: number) {
      const events = {
        main_tool: { series: 'main', delta: { tools: 1 } },
        subagent_tool: { series: 'subagent', delta: { tools: 1 } },
        branch_started: { series: 'subagent', delta: { branches_started: 1 } },
        branch_finished: { series: 'subagent', delta: { branches_finished: 1 } },
      } as const;
      const sample = events[event];
      if (!sample || !work.route) return;
      const { series } = sample;
      const actual: MetricsSeries =
        work.route.kind === 'initiative' ? `initiative_${series}` : series;
      transaction(token, (db) =>
        recordChatMetric(
          db,
          work.scope,
          work.id,
          `${event}:${ordinal}`,
          Date.now(),
          actual,
          sample.delta,
        ),
      );
    },
    admitModelAttempt(
      token: string,
      work: QueueWork,
      limits: ChatLimits | undefined,
      allow: () => boolean,
      now = Date.now,
      contextIds: readonly number[] = [],
      responseRate?: ResponseRateConfig,
      reservation?: TokenReservation,
      finalBudget?: FinalBudget,
      publicationFeedback = false,
    ) {
      const valid = (db: Database) =>
        publicationFeedback
          ? work.route?.isGroupChat === true &&
            work.route.kind !== 'initiative' &&
            this.publicationValid(token, work, true)
          : running(db, token, work);
      return transaction(token, (db) => {
        if (!valid(db) || !allow()) return false;
        const at = now();
        if (beforeInitiative(db, work, limits, responseRate, at)) return false;
        if (
          responseRate &&
          work.route?.isGroupChat &&
          !sources.has(work) &&
          activeMentionFlood(db, work.scope, at) !== null
        )
          return false;
        const priorSources = publicationFeedback ? undefined : sources.get(work);
        const ids = [...new Set([...(priorSources ?? [work.messageId]), ...contextIds])];
        if (
          !inPrivateScope(db, work.scope, () =>
            historySourcesVisible(db, work.scope.chatId, ids, at),
          )
        )
          return 'context_stale' as const;
        // После пробуждения другая работа могла занять часть квоты.
        const resumeMinimum =
          reservation && work.longTurn !== undefined
            ? Number(
                db.prepare('SELECT needed FROM long_tasks WHERE job_id=?').pluck().get(work.id) ??
                  0,
              )
            : 0;
        if (
          reservation &&
          !canReserveTokens(
            db,
            work.scope,
            work.route?.isGroupChat ?? false,
            reservation,
            at,
            finalBudget === undefined ? undefined : { jobId: work.id, budget: finalBudget },
            resumeMinimum,
          )
        ) {
          if (work.longTurn !== undefined)
            db.prepare('UPDATE long_tasks SET needed=max(needed,?) WHERE job_id=?').run(
              reservation.input +
                reservation.output +
                (finalBudget && finalBudget !== 'consume' ? finalBudget.protect : 0),
              work.id,
            );
          return reservation.purpose === 'initiative'
            ? ('initiative_budget_exhausted' as const)
            : ('token_budget_exhausted' as const);
        }
        const quota =
          limits && work.route && work.route.kind !== 'initiative'
            ? admitRequestQuota(db, work, limits, at)
            : true;
        if (quota === false || quota === 'quota_exhausted') return quota;
        const priorFinalBudget =
          reservation && finalBudget !== undefined
            ? db.prepare('SELECT final_budget FROM queue_jobs WHERE id=?').pluck().get(work.id)
            : undefined;
        if (reservation) {
          if (finalBudget === 'consume')
            db.prepare('UPDATE queue_jobs SET final_budget=0 WHERE id=?').run(work.id);
          else if (finalBudget)
            db.prepare('UPDATE queue_jobs SET final_budget=max(final_budget,?) WHERE id=?').run(
              finalBudget.protect,
              work.id,
            );
          insertTokenReservation(db, work.scope, reservation, at);
          if (resumeMinimum > 1)
            db.prepare('UPDATE long_tasks SET needed=1 WHERE job_id=?').run(work.id);
        }
        if (!publicationFeedback) sources.set(work, ids);
        // Если запрос не прошёл даже первый допуск, источники цитаты
        // впервые проверены здесь. Не теряем их до проверки публикации.
        else if (ids.length > 1)
          sources.set(work, [...new Set([...(sources.get(work) ?? []), ...ids])]);

        if (!reservation) return true;
        const { key } = reservation;
        const call: PendingCall = { failed: false };
        return {
          sent(step?: ModelStep) {
            transaction(token, (database) => {
              if (!valid(database) || beforeInitiative(database, work, limits, responseRate, now()))
                throw new StorageError('stale_scope');
              // Две ветви на всю работу. Первая отправка ветви и её счётчик
              // фиксируются вместе с попыткой, включая возобновления очереди.
              const mask =
                step?.executor === 'subagent' &&
                step.step === 0 &&
                (step.branch === 1 || step.branch === 2)
                  ? step.branch
                  : 0;
              if (
                work.longTurn !== undefined &&
                !publicationFeedback &&
                !database
                  .prepare(
                    `UPDATE long_tasks SET attempts=attempts+1,pending_calls=pending_calls+1,
                  branch_mask=branch_mask | ?
                  WHERE job_id=? AND state='active'
                  AND expires_at>?`,
                  )
                  .run(mask, work.id, now()).changes
              )
                throw new StorageError('stale_scope');
              recordSentModelAttempt(
                database,
                work.scope,
                key,
                { id: work.id, step },
                now(),
                reservation.detail,
              );
            });
            if (work.longTurn !== undefined && !publicationFeedback) {
              if (step?.executor === 'main') call.mainStep = step.step;
              const pending = pendingCalls.get(work) ?? new Set<PendingCall>();
              pending.add(call);
              pendingCalls.set(work, pending);
            }
          },
          failed() {
            call.failed = true;
            connection.run((database) =>
              database
                .transaction(() => recordFailedModelAttempt(database, work.scope, key))
                .immediate(),
            );
          },
          recordUsage(usage: LlmUsage) {
            // При штатном повторе одного шага ответ закрывает и известный отказ
            // без usage. Его резерв остаётся до собственной квитанции. Поздняя
            // квитанция не должна уменьшить счётчик другой попытки.
            const pending = pendingCalls.get(work);
            const recovered =
              !call.failed &&
              call.mainStep !== undefined &&
              (usage.input !== null || usage.output !== null);
            const finished = pending?.has(call)
              ? [...pending].filter(
                  (item) =>
                    item === call || (recovered && item.failed && item.mainStep === call.mainStep),
                )
              : [];
            connection.run((database) =>
              database
                .transaction(() => {
                  reconcileTokenReservation(database, work.scope, key, usage);
                  if (finished.length)
                    database
                      .prepare(
                        `UPDATE long_tasks SET pending_calls=pending_calls-? WHERE job_id=? AND pending_calls>=?
                         AND EXISTS(SELECT 1 FROM queue_jobs j WHERE j.id=long_tasks.job_id AND j.author_revision=?)`,
                      )
                      .run(finished.length, work.id, finished.length, work.authorRevision ?? 0);
                })
                .immediate(),
            );
            for (const item of finished) pending?.delete(item);
          },
          cancelBeforeSend() {
            connection.run((database) =>
              database
                .transaction(() => {
                  if (!deleteUnsentTokenReservation(database, work.scope, key)) return;
                  if (quota === 'charged') releaseRequestQuota(database, work);
                  if (typeof priorFinalBudget === 'number')
                    database
                      .prepare(
                        "UPDATE queue_jobs SET final_budget=? WHERE id=? AND owner=? AND state='running'",
                      )
                      .run(priorFinalBudget, work.id, token);
                  if (!publicationFeedback) {
                    if (priorSources) sources.set(work, priorSources);
                    else sources.delete(work);
                  }
                })
                .immediate(),
            );
          },
        };
      });
    },
    pruneTokenBudget(token: string, now = Date.now()) {
      return transaction(token, (db) => pruneTokenBudget(db, now));
    },
    pruneMetrics(token: string, now = Date.now()) {
      return transaction(token, (db) => pruneChatMetrics(db, now));
    },
    currentPublicationFlood(token: string, input: ResponsePublication, now = Date.now()): boolean {
      return transaction(token, () =>
        lifecycle.transaction(
          input.scope,
          (db) =>
            !!input.flood &&
            activeMentionFlood(db, input.scope, now) === input.flood.messageId &&
            readChatControl(db, input.scope.chatId).responseRevision ===
              input.flood.controlRevision,
        ),
      );
    },
    startPublication(
      token: string,
      input: ResponsePublication,
      config: ResponseRateConfig,
      notices: NoticeBackend,
      isCurrent: () => boolean,
      now = Date.now(),
      quota?: QuotaStore,
    ): ResponsePublicationAdmission {
      const { scope, key, messageId, route, notice, flood } = input;
      return transaction(token, () =>
        lifecycle.transaction(scope, (db) => {
          if (
            !isCurrent() ||
            !route.isGroupChat ||
            !historySourcesVisible(db, scope.chatId, [messageId])
          )
            return { allowed: false, reason: 'guard' };
          if (responseAlreadyStarted(db, scope, key)) {
            const continuation =
              !notice &&
              !flood &&
              route.kind !== 'initiative' &&
              db
                .prepare(
                  `SELECT 1 FROM recap_requests r JOIN queue_jobs j ON j.id=r.job_id
                WHERE j.chat_id=@chatId AND j.generation=@generation AND j.message_id=@messageId AND 'job:'||j.id=@key AND r.publishing=1
                UNION ALL SELECT 1 FROM document_requests d JOIN queue_jobs j ON j.id=d.job_id
                WHERE j.chat_id=@chatId AND j.generation=@generation AND j.message_id=@messageId AND 'job:'||j.id=@key
                AND d.result_text IS NOT NULL AND d.expires_at>@now
                UNION ALL SELECT 1 FROM pending_web_photos p JOIN queue_jobs j ON j.id=p.job_id
                WHERE j.chat_id=@chatId AND j.generation=@generation AND j.message_id=@messageId AND 'job:'||j.id=@key
                AND p.attempts=1 AND p.expires_at>@now
                UNION ALL SELECT 1 FROM image_generation_requests i JOIN queue_jobs j ON j.id=i.job_id
                WHERE j.chat_id=@chatId AND j.generation=@generation AND j.message_id=@messageId AND 'job:'||j.id=@key
                AND i.standalone=1 AND i.publishing=1 AND i.expires_at>@now`,
                )
                .get({ chatId: scope.chatId, generation: scope.generation, messageId, key, now });
            if (continuation) return { allowed: true };
            const speech =
              !notice &&
              !flood &&
              route.kind !== 'initiative' &&
              db
                .prepare(
                  `SELECT 1 FROM speech_jobs v JOIN queue_jobs j ON j.id=v.job_id
                WHERE j.chat_id=? AND j.generation=? AND j.message_id=? AND 'job:'||j.id=?
                AND v.confirmed=0 AND v.attachment IS NOT NULL`,
                )
                .get(scope.chatId, scope.generation, messageId, key);
            if (!speech) return { allowed: false, reason: 'guard' };
            db.prepare(
              `UPDATE response_rate_publications SET outcome='open'
              WHERE chat_id=? AND generation=? AND publication_key=? AND outcome='unknown'`,
            ).run(scope.chatId, scope.generation, key);
            return { allowed: true };
          }
          if (
            flood &&
            (activeMentionFlood(db, scope, now) !== flood.messageId ||
              readChatControl(db, scope.chatId).responseRevision !== flood.controlRevision)
          )
            return { allowed: false, reason: 'guard' };
          if (!responseSlotAvailable(db, scope, config.responsesPerMinute, now))
            return { allowed: false, reason: 'response_rate' };
          const permit = notice
            ? notices.reserve(scope, messageId, route, notice.interval, now, notice.kind)
            : null;
          if (notice && !permit) return { allowed: false, reason: 'notice_period' };
          if (route.kind === 'initiative') {
            const reservation = quota?.reserve(scope, now, true);
            if (!quota || !reservation) return { allowed: false, reason: 'initiative_quota' };
            const attempt = quota.beginAttempt(reservation, now);
            if (attempt === null) {
              quota.finish(reservation);
              return { allowed: false, reason: 'initiative_pause' };
            }
            initiativePublications.set(input, { quota, reservation, attempt });
          }
          startResponse(db, scope, key, now);
          return permit ? { allowed: true, permit } : { allowed: true };
        }),
      );
    },
    repeatInitiative(input: ResponsePublication) {
      const active = initiativePublications.get(input);
      if (active)
        active.quota.repeatUnconfirmedAttempt(active.reservation, active.attempt, Date.now());
    },
    confirmInitiative(
      token: string,
      input: ResponsePublication,
      notices: NoticeBackend,
      receipt: NoticeReceipt,
      text: string,
      replyToMessageId: string | undefined,
      isCurrent: () => boolean,
    ) {
      transaction(token, () => {
        const active = initiativePublications.get(input);
        requireInput(active);
        notices.recordAnswer(input.scope, receipt, text, replyToMessageId, isCurrent);
        requireInput(
          active.quota.recordDeliveredPart(
            active.reservation,
            active.attempt,
            receipt.messageId,
            Date.now(),
          ),
        );
      });
    },
    finishPublication(token: string, input: ResponsePublication, outcome: ResponseRateOutcome) {
      transaction(token, (db) => {
        finishResponse(db, input.scope, input.key, outcome);
        const active = initiativePublications.get(input);
        if (active) {
          if (outcome === 'failed') active.quota.rejectAttempt(active.reservation, active.attempt);
          active.quota.finish(active.reservation);
          initiativePublications.delete(input);
        }
      });
    },
    pruneResponseRate(token: string, config: ResponseRateConfig, now = Date.now()) {
      transaction(token, (db) => {
        pruneResponseRate(db, now);
        pruneMentionFlood(db, now, config.floodWindowMs);
      });
    },
    autonomousQuota(token: string, limits: ChatLimits, platform?: string) {
      return createAutonomousQuotaStore(
        (operation) => transaction(token, operation),
        (db, scope) => {
          requireInput(platform === undefined || scope.chatId.startsWith(`${platform}:`));
          lifecycle.assertScope(db, scope);
        },
        token,
        limits,
      );
    },
    pruneQuotas(token: string, limits: ChatLimits, platform?: string, now = Date.now()) {
      timestamp(now);
      const prefix = platform === undefined ? null : `${platform}:`;
      return transaction(token, (db) => ({
        requests: pruneRequestQuota(db, limits, now, prefix),
        autonomous: pruneAutonomousQuota(db, limits, now, prefix),
      }));
    },
    continuePublication(token: string, work: QueueWork) {
      return transaction(token, (db) => {
        if (!this.publicationValid(token, work)) {
          const discarded = db
            .prepare(
              `DELETE FROM recap_requests WHERE job_id=?
            AND job_id IN (SELECT id FROM queue_jobs WHERE chat_id=? AND generation=? AND state='terminal')`,
            )
            .run(work.id, work.scope.chatId, work.scope.generation);
          if (discarded.changes) finishMeasuredPublication(db, work.scope, work.id, 'unknown');
          return false;
        }
        const changed = db
          .prepare(
            'UPDATE recap_requests SET publication_retries=publication_retries+1,turn_after=(SELECT max(id)+1 FROM queue_jobs) WHERE job_id=? AND publishing=1 AND publication_retries<1',
          )
          .run(work.id);
        if (!changed.changes) {
          const discarded = db
            .prepare('DELETE FROM recap_requests WHERE job_id=? AND publication_retries>=1')
            .run(work.id);
          if (discarded.changes) finishMeasuredPublication(db, work.scope, work.id, 'unknown');
          return false;
        }
        db.prepare("UPDATE queue_jobs SET state='queued',outcome=NULL,owner=NULL WHERE id=?").run(
          work.id,
        );
        db.prepare('UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id=?').run(
          work.id,
        );
        return true;
      });
    },
    publicationValid(token: string, work: QueueWork, originalOnly = false): boolean {
      return transaction(token, (db) => {
        return (
          currentWork(db, work) &&
          (work.groupReplyAssessment !== 'name' ||
            currentGroupReply(db, work, Date.now()) !== null) &&
          !currentInitiative(db, work, Date.now()) &&
          workSourcesVisible(db, work, originalOnly) &&
          (rejectedChecks.has(work)
            ? !!db
                .prepare(
                  "SELECT 1 FROM chats WHERE chat_id=? AND enabled=1 AND response_mode<>'silent'",
                )
                .get(work.scope.chatId)
            : !!db
                .prepare(
                  "SELECT j.id FROM queue_jobs j JOIN chats s ON s.chat_id=j.chat_id WHERE j.id=? AND j.chat_id=? AND j.generation=? AND j.author_revision=? AND j.state='terminal' AND s.enabled=1 AND (j.route_kind IS NULL OR s.response_mode<>'silent')",
                )
                .get(work.id, work.scope.chatId, work.scope.generation, work.authorRevision ?? 0))
        );
      });
    },
    progress(token: string, work: QueueWork, payload: TracePayload) {
      return transaction(token, (db) => {
        if (!this.valid(token, work)) return false;
        let json: string;
        try {
          json = encodeTrace(payload, traces.config().maxRecordBytes);
        } catch (error) {
          if (!(error instanceof StorageError) || error.code !== 'limit_exceeded') throw error;
          traces.report('size_exceeded');
          json = encodeTrace(
            minimalTrace(payload, 'size_exceeded'),
            traces.config().maxRecordBytes,
          );
          traces.report('minimal_saved');
        }
        return (
          db
            .prepare('UPDATE response_traces SET payload=? WHERE job_id=? AND finished_at IS NULL')
            .run(json, work.id).changes === 1
        );
      });
    },
    finish(
      token: string,
      work: QueueWork,
      outcome: QueueOutcome,
      payload?: TracePayload,
      measurement?: {
        readonly processingMs: number;
        readonly quotaDenied: boolean;
        readonly queueFull?: boolean;
      },
    ): QueueOutcome | null {
      const commit = (
        minimal: boolean,
        reason: 'write_failed' | 'size_exceeded' = 'write_failed',
      ): QueueOutcome | null =>
        transaction(token, (db) => {
          requireInput(
            [
              'completed',
              'failed',
              'rate_limit',
              'interrupted',
              'expired',
              'message_missing',
              'deadline_exceeded',
            ].includes(outcome),
          );
          const state = db
            .prepare('SELECT state FROM chat_connections WHERE chat_id=? AND generation=?')
            .get(work.scope.chatId, work.scope.generation) as { state: string } | undefined;
          const final = state?.state === 'active' ? outcome : 'interrupted';
          // Ответ мог попасть в очередь после последнего чтения этапа и до
          // фиксации итога. Не открываем допуск к публикации при таком ответе.
          if (
            final === 'completed' &&
            work.longTurn !== undefined &&
            db
              .prepare(
                'SELECT 1 FROM long_task_edits WHERE job_id=? UNION ALL SELECT 1 FROM author_work_checks WHERE job_id=?',
              )
              .get(work.id, work.id) &&
            this.resumeLongTask(token, work, payload)
          )
            return null;
          const result = db
            .prepare(
              "UPDATE queue_jobs SET state='terminal',outcome=?,owner=NULL WHERE id=? AND owner=? AND state='running' AND author_revision=?",
            )
            .run(final, work.id, token, work.authorRevision ?? 0);
          if (result.changes !== 1) return null;
          exitWork(db, work.id, final, Date.now());
          if (final !== 'completed')
            db.prepare('DELETE FROM long_tasks WHERE job_id=?').run(work.id);
          if (final === 'completed')
            db.prepare(
              'DELETE FROM image_generation_requests WHERE job_id=? AND standalone=1 AND publishing=0',
            ).run(work.id);
          db.prepare('DELETE FROM chat_metrics_job_events WHERE job_id=?').run(work.id);
          if (work.route && work.route.kind !== 'initiative')
            addChatMetrics(
              db,
              work.scope,
              work.receivedAt,
              'requests',
              {
                ...(measurement ? { process_ms: measurement.processingMs, process_count: 1 } : {}),
                ...(measurement?.queueFull ? { queue_full: 1 } : {}),
                ...(measurement?.quotaDenied ? { quota_denied: 1 } : {}),
                ...(final === 'interrupted' ? { interrupted: 1 } : {}),
              },
              Date.now(),
              work.messageId,
            );
          if (work.authorReserve && measurement?.queueFull && final === 'completed') {
            // В журнале остаётся вход, расход выбора уже учтён. Запускать
            // обычную работу по этому сообщению после перезапуска нельзя.
            db.prepare('DELETE FROM queue_jobs WHERE id=? AND author_reserve=1').run(work.id);
            recordRouting(
              lifecycle,
              work.scope,
              { admission: { status: 'queue_full', messageId: work.messageId }, decision: null },
              traces.config().retentionDays,
              work.receivedAt,
            );
            return final;
          }
          const row = db
            .prepare('SELECT payload FROM response_traces WHERE job_id=?')
            .get(work.id) as { payload: string } | undefined;
          if (!row) throw new StorageError('operation_failed');
          const base = payload ?? (JSON.parse(row.payload) as TracePayload);
          const p: TracePayload = {
            ...base,
            resultKind: base.resultKind ?? final,
            publication:
              final === 'interrupted'
                ? {
                    rowId: 'silent_outcome',
                    tableVersion: 1,
                    reaction: 'silence',
                    status: 'suppressed',
                    reason:
                      base.publication.reason.startsWith('initiative_') ||
                      base.publication.reason === 'address_preference_changed'
                        ? base.publication.reason
                        : 'guard',
                  }
                : base.publication,
          };
          const json = encodeTrace(
            minimal ? minimalTrace(p, reason) : p,
            traces.config().maxRecordBytes,
          );
          db.prepare(
            'UPDATE response_traces SET finished_at=max(started_at,?),outcome=?,payload=? WHERE job_id=? AND finished_at IS NULL',
          ).run(Date.now(), final, json, work.id);
          if (
            db
              .prepare("SELECT id FROM queue_jobs WHERE chat_id=? AND state='queued' LIMIT 1")
              .get(work.scope.chatId)
          )
            turn(db, work.scope);
          return final;
        });
      try {
        const result = commit(false);
        if (work.authorReserve && measurement?.queueFull && result === 'completed')
          rejectedChecks.add(work);
        return result;
      } catch (error) {
        if (
          error instanceof StorageError &&
          (error.code === 'queue_lost_ownership' || error.failure)
        )
          throw error;
        traces.report(
          error instanceof StorageError && error.code === 'limit_exceeded'
            ? 'size_exceeded'
            : 'full_write_failed',
        );
        try {
          const result = commit(
            true,
            error instanceof StorageError && error.code === 'limit_exceeded'
              ? 'size_exceeded'
              : 'write_failed',
          );
          traces.report('minimal_saved');
          return result;
        } catch (failure) {
          if (
            failure instanceof StorageError &&
            (failure.code === 'queue_lost_ownership' || failure.failure)
          )
            throw failure;
          traces.report('trace_write_failed');
          throw new StorageError('operation_failed');
        }
      }
    },
    get(scope: ConnectionScope, id: number): QueueRecord | null {
      requireInput(Number.isSafeInteger(id) && id > 0);
      return lifecycle.transaction(
        scope,
        (db) =>
          (db
            .prepare(
              `SELECT id,message_id AS messageId,received_at AS receivedAt,expires_at AS expiresAt,state,outcome
        FROM queue_jobs WHERE chat_id=? AND generation=? AND id=?`,
            )
            .get(scope.chatId, scope.generation, id) as QueueRecord | undefined) ?? null,
      );
    },
  };
}
export type QueueBackend = ReturnType<typeof createQueueBackend>;
