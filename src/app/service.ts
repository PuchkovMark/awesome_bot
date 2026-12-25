import { authorWork } from '../storage/author-work-control';
import { participantActivityRecheck } from './participant-activity-recheck';
import { recordWarning } from '../storage/mute-status';
import { createPersonaReplies } from './persona-reply';
import type { PersonaReplies } from '../contracts/persona-reply';
import { privateContextStore } from '../storage/private-context-store';
import { chatKind } from '../storage/connection-scope';
import { conversationCommand } from '../core/context/private-conversation';
import { answerConversation } from './private-context-commands';
import { deepSeekWindow } from '../core/context/model-window';
import { tokenBudgetStore } from '../storage/token-budget-store';
import { replyAllowance } from '../core/agent-loop/short-reply';
import { memeCurrent } from './meme-tool';
import { mainInputMeter } from './main-input-meter';
import { openMastra } from './mastra/runtime';
import { openPrivateBridge } from './private-bridge';
import { ownerVkConsent } from './owner-vk-consent';
import { openCodexBridge } from './codex-bridge';
import type { CodexBridge } from '../contracts/codex-bridge';
import { createBotChannel } from './bot-channel';
import { clearTransferredRoutes, privateBridgeStore } from '../storage/vk-private-bridge';
import { ownerCommandsStore } from '../storage/owner-command-store';
import { createOwnerOperator } from './owner-operator';
import { isOperatorRequest } from '../contracts/owner-operator';
import { commandExecution } from './cabinet-command-execution';
import { createOwnerCommands } from './owner-commands';
import { isOwnerCommand } from '../contracts/owner-commands';
import { topicForgetIntent } from '../core/context/topic-forget-intent';
import { imageAnswers } from './image-answers';
import {
  addressedSlash,
  unsafeOrder,
  explicitOrder,
  commandHelp,
  commandInput,
  isCommandHelp,
  helpAction,
  unknownHint,
} from './command-help';
import { createQuestionnaireProgress } from '../core/questionnaire/progress';
import {
  isSaveSubmittedQuestionnaire,
  submittedQuestionnaireHint,
} from '../core/questionnaire/text';
import { submittedQuestionnaireHandler, validSubmittedReply } from './submitted-questionnaire';
import { createLlmAdmission } from '../core/llm-admission';
import { createPersonaCommands } from './persona-commands';
import { createQuestionnaireCommands, isQuestionnaireQuestions } from './questionnaire-commands';
import { dispatchCommand, trackCommandPart } from './command-dispatch';
import type { RouterOptions } from '../core/message-router/service';
import { questionnaireViewStore } from '../storage/questionnaire-view-store';
import { commandRequests } from './command-requests';
import { questionnaireAnswerHandler } from '../core/questionnaire/answer';
import { questionnaireProgressStore } from '../storage/questionnaire-progress-store';
import { createProfileCommands } from './profile-commands';
import { createProfileUpdates } from '../core/profile-updates/service';
import { installChatActions } from '../core/message-router/choice-actions';
import { createGroupReplyGate } from '../core/message-router/group-reply-gate';
import { createGroupReplyClient } from './group-reply-client';
import { deepSeekModel } from '../llm/deepseek-input';
import type { ModelRole } from '../contracts/model-profile';
import { applicationSemanticHistory } from './semantic-history';
import { localHistoryEncoder, type HistoryEncoder } from '../embeddings/e5';
import { applicationSummaries } from './chat-summaries';
import { documentAnswers } from './document-answers';
import { settleLongTask } from './long-task-progress';
import { taskProgress } from '../storage/long-task-store';
import {
  prepareAnswer,
  recoverPreparedAnswer,
  answerDocument as prepareControlFile,
} from './answer-document';
import { serviceWindow, type DelegationSettings } from './auxiliary-input-meter';
import { applicationTools } from './model-tools';
import { contextParticipantCards } from './context-participant-cards';
import { createGreetingService } from '../core/greetings/service';
import type { QuestionnaireInvitationSource } from '../core/greetings/invitation';
import { greetingStore } from '../storage/greeting-store';
import { addressPreferenceStore } from '../storage/address-preference-store';
import type { AddressPreferenceReference, ChatId, ConnectionScope } from '../contracts/index';
import { createAddressPreferenceHandlers } from './address-preferences';
import { createPersonalCommands, groupPersonalCommand } from './personal-data';
import { recapRecoveryWorker } from './recap-recovery';
import { personalDataStore } from '../storage/personal-data-store';
import { departedProfileBatch } from '../storage/participant-departures';
import { createVkChannel } from '../channels/index';
import type { ApplicationConfig } from '../config/application';
import {
  createAgentLoopQueue,
  createAuthorizationService,
  createContextPreparation,
  createLifecycleService,
  createMessageRouter,
  createPublicationService,
  createTokenBudgetAdministration,
  QueueError,
} from '../core/index';
import type { ChatQueue } from '../core/index';
import { createLlmSessionId } from '../llm/index';
import type { LlmClient } from '../llm/index';
import type { SafeLogger } from '../logger/index';
import type { ApplicationFailure } from '../logger/types';
import { catalogAdministration, installStarterPersonas } from '../storage/catalog-admin';
import { attachDocumentWorkspace } from '../storage/document-workspace';
import { openApplicationStorage } from './database-access';
import { StorageError, type Storage } from '../storage/index';
import { createChatOnboarding } from '../core/chat-onboarding/service';
import { canonicalTimezone, parseTimezoneCommand } from '../core/chat-onboarding/timezone';
import { vkLocalId } from '../channels/vk/outbound';
import { vkIntroductionReplayWindowMs } from '../channels/vk/introduction';
import { isVkGroupChat, isVkGroupChatId, vkChatId } from '../channels/vk/normalize';
import { setTimeout as delay } from 'node:timers/promises';
import { createAdminRecoveryService } from '../core/admin-recovery/service';
import { parseAdminRecoveryCommand } from '../core/admin-recovery/commands';
import { adminRecoveryStore } from '../storage/admin-recovery-store';
import { chatControlStore } from '../storage/chat-control-store';
import { createChatControlHandlers } from './chat-control';
import { createBotAdminCommands } from './bot-admin-commands';
import { createChatPassport } from './chat-passport';
import { chatPassportStore } from '../storage/chat-passport-store';
import { createHistoryHandlers } from './history-retention';
import { chatLimits, type ChatLimits } from '../core/chat-limits/config';
import { activeBans, enforceBans, type Enforcement } from '../core/moderation/ban';
import { muteHandler, restricted } from '../core/moderation/mute';
import { createTokenBudgetMembership } from '../core/chat-limits/token-budget-membership';
import { createUsageCommand, isUsageCommand } from './token-budget';
import { installedRecognizer } from '../speech/local';
import { createTranscription } from '../core/chat-queue/transcription';
import { createVoiceWork } from '../core/chat-queue/voice';
import { createOpenAiSpeech, type SpeechClient } from '../speech/openai';
import { recognizesSay, sayAction } from '../core/message-router/voice-intent';
import { createPausedChatCommands } from './paused-chats';
import { participantRegistryStore } from '../storage/participant-registry';
import { createParticipantSync } from './participant-sync';
import { silentCommands } from './silent-commands';
import { birthdayWorker } from './birthday-delivery';
import { reminderStore } from '../storage/reminder-store';
import { createGroupReminderHandlers, unconfirmedGroupReminder } from './group-reminders';
import { createReminderHandlers } from './reminders';
import { createMediaServices, type MediaDependencies } from './media-services';
import { forwardedMediaReader } from './document-tools';
import { pendingPhotoAnswer } from '../storage/web-answer-sources';
import { createAttemptSummary } from '../core/agent-loop/summary';

import { botRestartDrain, startServiceQueue } from './bot-restart';
import { localChat } from '../storage/cabinet-participants';
import { cabinetOperations, maintainCabinetSocket } from './cabinet-bot';
import { createServiceReads } from './bot-service';
import type { ApplicationStatus, ServiceHandler, VkServiceState } from '../contracts/bot-service';

interface ApplicationDependencies extends MediaDependencies {
  readonly personaReplies?: PersonaReplies;
  readonly personaClient?: LlmClient;
  readonly restartPreparationMs?: number;
  readonly privateBridgeSocket?: string;
  readonly codexSocket?: string;
  readonly bindService?: (handle: ServiceHandler) => () => void;
  readonly toolMode?: 'code' | 'standard';
  readonly vk?: Parameters<typeof createVkChannel>[1];
  readonly client?: LlmClient;
  readonly speech?: SpeechClient;
  readonly recognizer?: import('../contracts/voice-message').LocalRecognizer;
  readonly presentationImages?: import('../contracts/presentation-image').PresentationImageProviders;
  readonly auxiliaryClient?: LlmClient;
  readonly commandChoiceClient?: LlmClient | null;
  readonly taskChoiceClient?: LlmClient;
  readonly recapClient?: LlmClient;
  readonly delegationClient?: LlmClient;
  readonly delegation?: DelegationSettings;
  readonly historyEncoder?: HistoryEncoder;
  readonly groupReplyClient?: LlmClient;
  readonly readyTimeoutMs?: number;
  readonly stopTimeoutMs?: number;
  readonly onboardingIntervalMs?: number;
  readonly administrationIntervalMs?: number;
  readonly reminderIntervalMs?: number;
  readonly greetingIntervalMs?: number;
  readonly questionnaireInvitations?: Pick<QuestionnaireInvitationSource, 'state'>;
  readonly greetingRules?: (scope: ConnectionScope) => string | undefined;
  readonly membershipScanMs?: number;
  readonly membershipStaggerMs?: number;
  readonly chatLimits?: Partial<ChatLimits>;
}

export async function runApplication(
  config: ApplicationConfig,
  logger: SafeLogger,
  externalSignal: AbortSignal,
  dependencies: ApplicationDependencies = {},
): Promise<ApplicationFailure | null> {
  const controller = new AbortController();
  const signal = controller.signal;
  const input = new AbortController();
  const stopping = Promise.withResolvers<void>();
  const deadline = Promise.withResolvers<'stop_timeout'>();
  let reason: ApplicationFailure | null = null;
  let storage: Storage | undefined;
  let mastra: Awaited<ReturnType<typeof openMastra>> | undefined;
  let closeDocumentWorkspace: (() => void) | undefined;
  let authorization: Awaited<ReturnType<typeof createAuthorizationService>> | undefined;
  let queue: ChatQueue | undefined;
  let queueStop: Promise<void> | undefined;
  let poll: Promise<void> | undefined;
  let transcriptionWork: Promise<void> | undefined;
  let introductionWork: Promise<void> | undefined;
  let administrationWork: Promise<void> | undefined;
  let membershipWork: Promise<void> | undefined;
  let greetingWork: Promise<void> | undefined;
  let recheckWork: Promise<void> | undefined;
  let birthdayWork: Promise<void> | undefined;
  let reminderWork: Promise<void> | undefined;
  let recapRecoveryWork: Promise<void> | undefined;
  let semanticWork: Promise<void> | undefined;
  let localEncoder: ReturnType<typeof localHistoryEncoder> | undefined;
  let summaryWork: Promise<void> | undefined;
  let profileUpdateWork: Promise<void> | undefined;
  let groupReplyWork: Promise<void> | undefined;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  const activity = new Set<Promise<void>>();
  function trackActivity(operation: Promise<void>) {
    activity.add(operation);
    void operation.catch(() => {}).finally(() => activity.delete(operation));
  }
  const publications = new Set<Promise<unknown>>();

  let ready = false;
  let vkStatus: VkServiceState = 'starting';
  let operator: ReturnType<typeof createOwnerOperator> | undefined;
  let ownerCommands: ReturnType<typeof createOwnerCommands> | undefined;
  let codex: CodexBridge | undefined;
  let closeCabinet: (() => Promise<void>) | undefined;
  let serviceReads: ReturnType<typeof createServiceReads> | undefined;
  const drain = botRestartDrain(
    signal,
    () => {
      return ready && publications.size === 0 && queue?.isDrained() === true;
    },
    dependencies.restartPreparationMs ?? 32_000,
  );
  const releaseService = dependencies.bindService?.((request) => {
    if (config.vk.gatewaySocket && request.operation.startsWith('operator_link'))
      return { ok: false, error: 'unavailable' };
    if (isOperatorRequest(request))
      return operator && !signal.aborted ? operator(request) : { ok: false, error: 'unavailable' };
    if (request.operation === 'restart') return drain.prepare();
    if (request.operation === 'force_restart') return { ok: false, error: 'invalid_request' };
    if (isOwnerCommand(request))
      return !signal.aborted && ownerCommands
        ? ownerCommands(request)
        : { ok: false, error: 'unavailable' };
    if (request.operation !== 'status')
      return !signal.aborted && serviceReads
        ? serviceReads(request)
        : { ok: false, error: 'unavailable' };
    const stats = queue?.stats();
    if (ready && !signal.aborted && !queue?.isRunning()) return { ok: false, error: 'busy' };
    const value: ApplicationStatus = {
      state: signal.aborted ? 'stopping' : ready ? 'running' : 'starting',
      vk: vkStatus,
      queue: stats ? { queued: stats.depthQueued, running: stats.depthRunning } : null,
    };
    return { ok: true, value };
  });

  function trackPublication(work: Promise<unknown>) {
    const operation = work
      .catch((error: unknown) => logger.componentError(error))
      .finally(() => publications.delete(operation));
    publications.add(operation);
    trackCommandPart(operation);
  }

  function stop(failure: ApplicationFailure | null) {
    if (signal.aborted) return;
    reason = failure;
    stopTimer = setTimeout(() => {
      deadline.resolve('stop_timeout');
      input.abort();
    }, dependencies.stopTimeoutMs ?? 15_000);
    clearTimeout(readyTimer);
    if (failure) input.abort();
    controller.abort();
    queueStop = queue?.stop(input.signal);
    // До завершения запуска сохраняем исходный Promise. Его отказ учитывается при общей остановке.
    if (queueStop) queueStop.catch(() => {});
    stopping.resolve();
  }

  const stopFromSignal = () => stop(null);
  externalSignal.addEventListener('abort', stopFromSignal, { once: true });
  if (externalSignal.aborted) stopFromSignal();

  const startup = (async () => {
    let startupFailure: ApplicationFailure = 'storage_failed';
    try {
      if (signal.aborted) return;
      storage = await openApplicationStorage(config.databasePath, {
        versioning: config.versioning,
        messageRetentionDays: config.tracing.messageRetentionDays,
      });
      if (signal.aborted) return;
      if (config.documentWorkspaceDir)
        closeDocumentWorkspace = attachDocumentWorkspace(storage, config.documentWorkspaceDir);
      installStarterPersonas(storage, Date.now());
      let canWritePrivate: (chatId: ChatId) => Promise<boolean> = async () => false;
      const lifecycle = createLifecycleService({
        storage,
        ownerId: config.authorization.ownerId,
        source: {
          async observe({ chatId }) {
            return (await canWritePrivate(chatId))
              ? { confidence: 'confirmed', bot: 'present' }
              : { confidence: 'unavailable', bot: 'unknown' };
          },
        },
      });
      const privacy = personalDataStore(storage);
      const questionnaireProgress = createQuestionnaireProgress(storage);
      const registry = participantRegistryStore(storage);
      privacy.purgeExpired(Date.now());
      privacy.cleanup(Date.now());
      registry.purgeDeparted(Date.now());
      const controls = chatControlStore(storage);
      const adminStore = adminRecoveryStore(storage);
      const speech =
        dependencies.speech ??
        (config.speech ? createOpenAiSpeech(config.speech.apiKey) : undefined);
      const bridgePeer = vkLocalId(config.authorization.ownerId)!;
      const externalGateway = !!config.vk.gatewaySocket;
      if (externalGateway) clearTransferredRoutes(storage, config.vk.groupId, bridgePeer);
      const bridgeStore = privateBridgeStore(storage, config.vk.groupId, bridgePeer);
      let bridge: Awaited<ReturnType<typeof openPrivateBridge>> | undefined;
      const group = isVkGroupChatId;
      const llmAdmission = createLlmAdmission(
        config.llmAdmission,
        undefined,
        () => queue?.llmRecovery,
        (outcome) => logger.event({ event: 'llm_admission', outcome }, 'info'),
      );
      const waitForModel = config.llm.model === deepSeekModel;
      mastra = await openMastra(logger);
      if (signal.aborted) return;
      const { createModelClient } = await import('./mastra/model');
      const runtime = mastra;
      const roleClient = (role: ModelRole) =>
        createModelClient(runtime, { ...config.llm, model: deepSeekModel }, role, {
          window: config.context.modelContextTokens,
          ...(role === 'answer' && { timeoutMs: 'provider' as const }),
        });
      const services = serviceWindow(config.context.modelContextTokens);
      const meter = await mainInputMeter(config.llm.model, config.context.modelContextTokens);
      const replyBudget = tokenBudgetStore(storage);
      const replyWindow = {
        window: config.context.modelContextTokens,
        maxOutput: waitForModel ? deepSeekWindow.maxOutput : config.context.maxOutputTokens,
        ...(meter && { meter }),
      };
      const replyClient = dependencies.client ?? roleClient('answer');
      const personaReplies =
        dependencies.personaReplies ??
        createPersonaReplies({
          storage,
          group,
          signal,
          admission: llmAdmission,
          client: dependencies.personaClient ?? dependencies.client ?? roleClient('persona'),
          replyWindow,
          sessionId: createLlmSessionId('persona:' + config.sessionSecret),
          measure: (value) => logger.event({ event: 'persona_reply', ...value }, 'info'),
        });
      const channel: ReturnType<typeof createVkChannel> = createBotChannel(
        {
          ...config.vk,
          personaReplies,
          prepareControlFile: (text, signal, caption, prefix) =>
            prepareControlFile(text, {
              signal,
              ...(caption && { caption }),
              ...(prefix && { prefix }),
              ...(documents && { converter: documents.converter }),
            }),
          ...(!externalGateway && {
            privateStore: bridgeStore,
            routePrivate: (message) => personalRouting.route(message),
            privateCurrent: (message) => {
              if (message.peerId !== bridgePeer) return true;
              const row = bridgeStore.owner.get(message.cmid);
              return !row || (row.step === 'bot' && bridgeStore.owner.current(row.epoch));
            },
          }),
          lifecycle,
          chats: storage.chats,
          signal,
          inputSignal: input.signal,
          owner: config.authorization.ownerId,
          enabled: (scope) => controls.read(scope).enabled,
          captureAdmission: (scope) => {
            try {
              return controls.capture(scope);
            } catch {
              return () => ({ journal: false, ordinary: false });
            }
          },
          greetPrivate: (scope, current) => onboarding.greetPrivate(scope, current),
          async onMembershipChanged(scope, event, identity) {
            const user = event.subjectId && vkLocalId(event.subjectId);
            if (
              registry.observe(
                scope,
                event,
                identity,
                group(scope.chatId) && typeof user === 'number' && user > 0,
              )
            ) {
              membership.request(scope);
              wakeGreeting();
            }
          },
          verifyFirstPrivate(message) {
            return message.text.trim().length > 0 || message.attachments.length > 0;
          },
          onVoiceEdit(message) {
            if (!queue?.isRunning()) return false;
            try {
              return (
                transcription.late(
                  lifecycle.admissionScope(message.chatId),
                  message,
                  message.attachments,
                ) === true
              );
            } catch {
              return false;
            }
          },
          onRecapChange: (chat, id, deleted) => recapRecovery.change(chat, id, deleted),
          openCheckpoint: () => queue!.pollCheckpoint(String(config.vk.groupId)),
          ...(dependencies.bindService && { enterPage: drain.enterPage }),
          onPollProgress: () => readyTimer?.refresh(),
          ownerToggle: (message) => chatControl.ownerToggle(message, config.vk.groupId),
          onPendingMembership(event, identity) {
            registry.observePending(
              event,
              identity,
              event.subjectId !== null,
              () => queue?.isRunning() === true,
            );
          },
          onDiagnostic(reason) {
            if (reason === 'previous_position' || reason === 'new_position') vkStatus = 'connected';
            else if (reason !== 'delivery_allowed' && reason !== 'delivery_unavailable')
              vkStatus = reason === 'startup' ? 'starting' : 'disconnected';
            logger.event({ event: 'vk_connection', reason }, 'info');
          },
          onReady() {
            if (signal.aborted || ready) return;
            vkStatus = externalGateway ? 'disconnected' : 'connected';
            ready = true;
            clearTimeout(readyTimer);
            logger.event({ event: 'application_ready' }, 'info');
            transcriptionWork = transcription.run().catch(() => stop('storage_failed'));
            introductionWork = onboarding.run().catch(() => stop('vk_failed'));
            membershipWork = membership.run().catch(() => stop('storage_failed'));
            administrationWork = checkAdministration().catch(() => stop('vk_failed'));
            greetingWork = deliverGreetings().catch(() => stop('storage_failed'));
            if (externalGateway) {
              recheckWork = participantActivityRecheck({
                storage: connectedStorage,
                signal,
                poll: pollMaintenance,
                idle: () => vkStatus === 'connected' && queue?.isDrained() === true,
                verify: (batch, current) =>
                  channel.verifyParticipantActivity(
                    Number(batch.chatId.slice(3)),
                    batch.rows,
                    current,
                  ),
              })
                .run()
                .catch(() => stop('storage_failed'));
            }
            birthdayWork = birthdays
              .run(() =>
                pollMaintenance(() =>
                  vkStatus === 'connected'
                    ? birthdays.due(Date.now()).flatMap((row) => {
                        if (!group(row.chatId)) return [];
                        const scope = lifecycle.admissionScope(row.chatId);
                        return scope.generation === row.generation ? [scope] : [];
                      })
                    : [],
                ),
              )
              .catch(() => stop('storage_failed'));
            reminderWork = deliverReminders().catch(() => stop('storage_failed'));
            recapRecoveryWork = recapRecovery.run().catch(() => stop('storage_failed'));
            semanticWork = semantic?.run().catch(() => stop('storage_failed'));
            summaryWork = summaries.run().catch(() => stop('storage_failed'));
            profileUpdateWork = profileUpdates.run().catch(() => stop('storage_failed'));
            groupReplyWork = groupReplyGate
              .run(pollMaintenance)
              .catch(() => stop('storage_failed'));
          },
        },
        dependencies.vk,
        () =>
          !!queue?.isRunning() &&
          (!queue.llmRecovery || queue.llmRecovery.availability() === 'available') &&
          (!ownerServiceHelpOnly() || !!lifecycle.recoveryCandidate(config.authorization.ownerId)),
        () =>
          lifecycle.activeChatIds('vk').flatMap((chatId) => {
            try {
              const scope = lifecycle.admissionScope(chatId);
              const state = controls.read(scope);
              return [
                {
                  peer: vkLocalId(chatId)!,
                  generation: scope.generation,
                  allowed: state.enabled && state.mode !== 'silent',
                },
              ];
            } catch {
              return [];
            }
          }),
      );
      const recognizer = dependencies.recognizer ?? installedRecognizer();
      const transcription = createTranscription({
        storage,
        port: channel.voiceMessage,
        signal,
        hasSynthesis: !!speech,
        ...(recognizer && { recognizer }),
        scopes: () => lifecycle.activeChatIds('vk').map((chat) => lifecycle.admissionScope(chat)),
        ready: () => channel.historyReady() && queue?.isRunning() === true,
      });
      const recapRecovery = recapRecoveryWorker(
        storage,
        channel.verifyRecapMessages,
        () => queue?.isRunning() === true,
        signal,
      );
      canWritePrivate = (chatId) =>
        channel.reminderDelivery(chatId).canWrite({ signal: input.signal });
      const reminders = createReminderHandlers({
        storage,
        channel,
        lifecycle,
        signal,
        track: trackPublication,
        limit: config.responseRate.responsesPerMinute,
      });
      const groupReminders = createGroupReminderHandlers({
        storage,
        personalAllowed: async (scope, user) =>
          !!authorization &&
          (
            await authorization.check(
              authorization.context({ scope, userId: user }),
              'reminder.manage',
            )
          ).allowed,
        channel,
        lifecycle,
        signal,
        limit: config.responseRate.responsesPerMinute,
        authorized: async (scope, userId) =>
          !!authorization &&
          (await authorization.check(authorization.context({ scope, userId }), 'reminder.group'))
            .allowed,
      });
      const pollMaintenance = <T>(select: () => T) => queue?.pollMaintenance(select);
      const birthdays = birthdayWorker({
        storage,
        channel,
        signal,
        limit: config.responseRate.responsesPerMinute,
        current: (scope) =>
          vkStatus === 'connected' && !!queue?.isRunning() && lifecycle.isAdmissionCurrent(scope),
      });
      async function deliverReminders() {
        while (!signal.aborted) {
          const personalDue = await reminders.due(pollMaintenance);
          if ((await groupReminders.due(pollMaintenance)) || personalDue) continue;
          try {
            await delay(dependencies.reminderIntervalMs ?? 1_000, undefined, { signal });
          } catch {
            return;
          }
        }
      }
      const conversations = privateContextStore(storage);
      const historyRevision = (scope: ConnectionScope) =>
        group(scope.chatId) ? lifecycle.sourceRevision(scope) : conversations.number(scope);
      const enforcement: Enforcement = {
        storage,
        moderate: channel.moderate,
        limit: config.responseRate.responsesPerMinute,
        clock: Date.now,
        current: (scope) =>
          !!queue?.isRunning() && !signal.aborted && lifecycle.isAdmissionCurrent(scope),
        publish: async (scope, text, current, abort, muteRevision) => {
          const receipt = await channel.deliverGroupControl(scope, text, {
            signal: abort,
            isCurrent: current,
            allow: async () => current(),
          });
          if (!receipt) return false;
          recordWarning(enforcement.storage, scope, receipt, text, muteRevision);
          return true;
        },
      };
      const membership = createParticipantSync({
        signal,
        activeGroups: () => lifecycle.activeChatIds('vk').filter(group),
        scopeFor: lifecycle.admissionScope,
        confirmed: wakeGreeting,
        isCurrent: lifecycle.isAdmissionCurrent,
        refresh: createTokenBudgetMembership(storage, async (scope, abort) => {
          if (!activeBans(enforcement, scope)) return channel.humanMembership(scope, abort);
          const page = await channel.controlMembers(scope, abort);
          if (await enforceBans(enforcement, scope, page, abort))
            return channel.humanMembership(scope, abort);
          return page;
        }),
        scanMs: dependencies.membershipScanMs ?? dependencies.administrationIntervalMs ?? 1_000,
        staggerMs: dependencies.membershipStaggerMs ?? 5 * 60_000,
      });
      async function checkAdministration() {
        while (!signal.aborted) {
          channel.retryGroups();
          profiles.prune(Date.now());
          passports.prune(Date.now());
          const moreProfiles = privacy.purgeExpired(Date.now()) === 100;
          const moreMessages = privacy.cleanup(Date.now()) === 100;
          const moreDepartures = registry.purgeDeparted(Date.now()) === departedProfileBatch;
          if (moreProfiles || moreMessages || moreDepartures) {
            await delay(0);
            continue;
          }
          for (const chatId of lifecycle.activeChatIds('vk').filter(group)) {
            if (signal.aborted) return;
            try {
              const scope = lifecycle.admissionScope(chatId);
              const role = adminStore.communityRole(chatId);
              const guard = {
                signal,
                isCurrent: () => !signal.aborted && lifecycle.isAdmissionCurrent(scope),
              };
              await lifecycle.refreshAdministration(scope, (input) =>
                channel.administrationEvidence.observe(scope, input, guard),
              );
              if (role !== true && adminStore.communityRole(chatId) === true) {
                const active = lifecycle.admissionScope(chatId);
                if (registry.lastAttemptIncomplete(active)) membership.request(active);
              }
            } catch {
              /* Подключение и сведения будут проверены в следующем цикле. */
            }
          }
          try {
            await delay(dependencies.administrationIntervalMs ?? 30_000, undefined, { signal });
          } catch {
            return;
          }
        }
      }
      const onboarding = createChatOnboarding({
        storage,
        lifecycle,
        port: channel.introduction!,
        signal,
        replayWindowMs: vkIntroductionReplayWindowMs,
        groups: () => lifecycle.activeChatIds('vk').filter(group),
        ...(dependencies.onboardingIntervalMs === undefined
          ? {}
          : { intervalMs: dependencies.onboardingIntervalMs }),
      });
      const {
        imageService,
        weather,
        searchService,
        documents,
        describeMedia,
        mediaHelp,
        selectDocument,
      } = createMediaServices({
        storage,
        channel,
        config,
        dependencies,
        logger,
        group,
      });
      const addressPreferences = addressPreferenceStore(storage);
      const windows = greetingStore(storage);
      const greetings = createGreetingService({
        personaReplies,
        store: {
          ...windows,
          due: (now) => pollMaintenance(() => windows.due(now)) ?? null,
        },
        profiles: storage.profileFacts,
        address: addressPreferences,
        scope: (window) => {
          const scope = lifecycle.admissionScope(window.chatId);
          if (scope.generation !== window.generation)
            throw Error('Приветствие относится к прежнему подключению.');
          return scope;
        },
        scopeCurrent: lifecycle.isAdmissionCurrent,
        signal,
        limit: config.responseRate.responsesPerMinute,
        ...(dependencies.greetingRules ? { rules: dependencies.greetingRules } : {}),
        questionnaire: questionnaireProgress.invitations(
          dependencies.questionnaireInvitations ?? {
            state(scope, user) {
              const state = controls.read(scope);
              return state.enabled &&
                state.mode !== 'silent' &&
                privacy.profileAllowed(scope, user, Date.now())
                ? 'available'
                : 'unavailable';
            },
          },
        ),
        port: {
          writing: (scope, guard) => channel.introduction!.writing(scope, 'chat', guard),
          name: channel.getUserName,
          send: channel.sendGreeting,
          sendInvitation: channel.sendQuestionnaireInvitation,
          confirmInvitation: channel.confirmQuestionnaireInvitation,
        },
      });
      let greetingWait: AbortController | undefined;
      function wakeGreeting() {
        greetingWait?.abort();
      }
      async function deliverGreetings() {
        greetings.recover();
        while (!signal.aborted) {
          if (await greetings.due()) continue;
          greetingWait = new AbortController();
          try {
            await delay(dependencies.greetingIntervalMs ?? 1000, undefined, {
              signal: AbortSignal.any([signal, greetingWait.signal]),
            });
          } catch (error) {
            if (!signal.aborted && !greetingWait.signal.aborted) throw error;
          } finally {
            greetingWait = undefined;
          }
        }
      }

      const addressCurrent = (scope: ConnectionScope, reference: AddressPreferenceReference) => {
        try {
          return addressPreferences.current(scope, reference);
        } catch {
          return false;
        }
      };
      const passport = chatPassportStore(storage);
      const auxiliaryClient = dependencies.auxiliaryClient ?? roleClient('helper');
      if (config.historyModelPath && !dependencies.historyEncoder)
        localEncoder = localHistoryEncoder(config.historyModelPath);
      const historyEncoder = dependencies.historyEncoder ?? localEncoder;
      const semantic =
        historyEncoder &&
        applicationSemanticHistory(
          storage,
          historyEncoder,
          channel.platform,
          signal,
          (scope) =>
            channel.historyReady() && !!queue?.isRunning() && lifecycle.isAdmissionCurrent(scope),
        );
      const { recapExecutor } = await import('./mastra/recap');
      const summaries = applicationSummaries({
        processPart: recapExecutor(runtime, storage),
        storage,
        llmAdmission,
        client: dependencies.recapClient ?? dependencies.auxiliaryClient ?? roleClient('recap'),
        memoryClient:
          dependencies.recapClient ?? dependencies.auxiliaryClient ?? roleClient('memory'),
        model: deepSeekModel,
        ...(waitForModel && { recapWindow: services }),
        sessionSecret: config.sessionSecret,
        ...config.summaries,
        modelContext: config.context.modelContextTokens,
        signal,
        platform: channel.platform,
        group,
        inputBudget: config.context.inputBudgetTokens,
        backgroundReady: () =>
          channel.historyReady() &&
          !!queue?.isRunning() &&
          !queue.signal.aborted &&
          queue.stats().depthQueued === 0 &&
          queue.stats().depthRunning === 0,
      });
      const { inputBudgetTokens, ...defaults } = config.context;
      const preparation = createContextPreparation({
        ...(meter && { meter }),
        attachmentDetails: channel.attachmentDetails,
        forwardedMedia: forwardedMediaReader(storage, selectDocument, documents),
        mediaHelp: describeMedia,
        summaries: summaries.context,
        storage,
        config: meter && inputBudgetTokens === 16000 ? defaults : config.context,
        logger,
        sessionId: createLlmSessionId(config.sessionSecret, historyRevision),
        capabilities: ({ chatId }) => channel.capabilities({ chatId }),
        ...(config.llm.model === 'deepseek-v4.1-flash' && {
          photo: { lookup: channel.messagePhoto },
        }),
        addressForm: addressPreferences.resolve,
        participantCards: contextParticipantCards(storage),
        passport: { read: passport.read, current: passport.current },
      });
      const contextFailure = preparation.checkStartup(
        await catalogAdministration(storage).systemPrompt(),
      );
      if (contextFailure) {
        stop(contextFailure);
        return;
      }
      if (signal.aborted) return;
      authorization = await createAuthorizationService({
        config: config.authorization,
        store: storage.authorization,
        chatKind,
      });
      if (signal.aborted) return;

      startupFailure = 'queue_failed';
      const actionAdapter: import('../contracts/index').ChannelAdapter = channel;
      const measure = mastra ? (await import('./mastra/scorers')).measureReply : undefined;
      const publication = createPublicationService({
        ...(measure && {
          observeReply: (trace) => trackActivity(measure(trace, logger).catch(() => undefined)),
        }),
        personaReplies,
        ...(actionAdapter.actions && {
          actions: { port: actionAdapter.actions, author: `vk:-${config.vk.groupId}` as const },
        }),
        storage,
        port: channel.publicationPort,
        settleLongTask: (store, work, outcome) =>
          settleLongTask(store, work, outcome, channel, config.responseRate.responsesPerMinute),
        prepareAnswer: prepareAnswer({ storage, channel, ...(documents && { documents }) }),
        addressCurrent,
        responseBudget: () => queue?.responseBudget,
      });
      const modelClient = dependencies.client ?? roleClient('questionnaire');
      const profileUpdates = createProfileUpdates({
        storage,
        llmAdmission,
        logger,
        client: dependencies.client ?? roleClient('profile'),
        sessionId: createLlmSessionId('profile-update:' + config.sessionSecret, historyRevision),
        scope: lifecycle.admissionScope,
        group,
        signal,
        modelContextTokens: config.context.modelContextTokens,
        maxOutputTokens: preparation.config.maxOutputTokens,
      });
      const connectedStorage = storage;
      const questionnaireAttempts = questionnaireProgressStore(storage);
      const mainClient = dependencies.client ?? roleClient('document');
      const web = searchService && {
        create: searchService,
        groupId: config.vk.groupId,
        client: dependencies.client ?? roleClient('service'),
      };
      const answerDocument =
        documents &&
        documentAnswers({
          storage,
          groupId: config.vk.groupId,
          authorized: async (scope, userId) =>
            !!authorization &&
            (await authorization.role(authorization.context({ scope, userId }))).allowed,
          adapter: channel,
          mediaHelp,
          reader: documents.reader,
          converter: documents.converter,
          client: mainClient,
          sessionId: createLlmSessionId('document:' + config.sessionSecret, historyRevision),
          maxOutputTokens: preparation.config.maxOutputTokens,
          inputLimit: config.context.modelContextTokens - preparation.config.maxOutputTokens,
          model: config.llm.model,
          admission: llmAdmission,
          ...(imageService && { imageGeneration: imageService }),
          ...(dependencies.presentationImages && { images: dependencies.presentationImages }),
          ...(web && { web }),
        });
      const answerImage =
        imageService &&
        imageAnswers({
          storage,
          groupId: config.vk.groupId,
          authorized: async (scope, userId) =>
            !!authorization &&
            (await authorization.role(authorization.context({ scope, userId }))).allowed,
          adapter: channel,
          context: authorization.context,
          model: config.llm.model,
          generation: imageService,
          prepare: (work) => preparation.prepare(work),
        });
      const questionnaires = createQuestionnaireCommands({
        storage,
        authorization,
        lifecycle,
        channel,
        signal,
        progress: questionnaireProgress,
        track: trackPublication,
      });
      // Очередь может восстановить задание до завершения подключения маршрута.
      const handlers: {
        router?: RouterOptions;
        service?: NonNullable<Parameters<typeof channel.startRouted>[2]>;
      } = {};
      const chooseCommand =
        dependencies.commandChoiceClient === null ||
        (dependencies.client !== undefined && dependencies.commandChoiceClient === undefined)
          ? undefined
          : commandRequests({
              dispatch: (call) =>
                handlers.router
                  ? dispatchCommand(
                      handlers.router,
                      config.vk.groupId,
                      call,
                      handlers.service?.command,
                    )
                  : Promise.resolve(false),
              observing: () => !signal.aborted && !!queue?.isRunning() && vkStatus === 'connected',
              submit: (work) => answerSubmitted(work, true),
              channel,
              questionnaires,
              lifecycle,
              groupId: config.vk.groupId,
              storage,
              authorization,
              client: dependencies.commandChoiceClient ?? roleClient('routing'),
              sessionId: createLlmSessionId('commands:' + config.sessionSecret, historyRevision),
              admission: llmAdmission,
              modelContextTokens: config.context.modelContextTokens,
            });
      const answerQuestionnaire = questionnaireAnswerHandler({
        async command(work, kind) {
          const current = () =>
            !work.signal.aborted &&
            work.isCurrent() &&
            controls.read(work.scope).enabled &&
            controls.read(work.scope).mode !== 'silent';
          const message = await connectedStorage.messages.get(work.scope, work.messageId);
          if (
            !message ||
            message.role !== 'user' ||
            !current() ||
            !handlers.router ||
            message.forwardedSources?.length
          )
            return null;
          if (
            !authorization ||
            !questionnaireAttempts.commandAuthor(work.scope, message.id, message.userId)
          )
            return null;
          if (
            kind === 'view_self' &&
            !questionnaireViewStore(connectedStorage).read(
              work.scope,
              work.scope,
              message.userId,
              message.userId,
              Date.now(),
            )?.filled
          )
            return null;
          const syntax =
            kind === 'pause_form'
              ? '/анкета пауза'
              : kind === 'cancel_form'
                ? '/анкета отмена'
                : '/анкета показать';
          const done = await dispatchCommand(handlers.router, config.vk.groupId, {
            scope: work.scope,
            actor: authorization.context({ scope: work.scope, userId: message.userId }),
            source: { ...message, senderBot: false },
            group: true,
            syntax,
            current,
          });
          return done ? { outcome: 'completed' } : null;
        },
        personaReplies,
        llmAdmission,
        store: questionnaireAttempts,
        client: modelClient,
        sessionId: createLlmSessionId(config.sessionSecret, historyRevision),
        maxOutputTokens: preparation.config.maxOutputTokens,
        inputLimit: config.context.modelContextTokens - preparation.config.maxOutputTokens,
        modelName: config.llm.model,
      });
      const answerSubmitted = submittedQuestionnaireHandler({
        storage,
        personaReplies,
        sessionId: createLlmSessionId('submission:' + config.sessionSecret, historyRevision),
        maxOutputTokens: preparation.config.maxOutputTokens,
        authorized: async (scope, userId) => {
          if (!authorization) return false;
          const actor = authorization.context({ scope, userId });
          return (
            (await authorization.role(actor)).allowed &&
            (await authorization.check(actor, 'onboarding.self.manage', userId)).allowed
          );
        },
        prepare: (work) => preparation.prepare(work),
        client: modelClient,
        llmAdmission,
        inputLimit: config.context.modelContextTokens - preparation.config.maxOutputTokens,
        modelName: config.llm.model,
      });
      queue = createAgentLoopQueue({
        resumePublication: recoverPreparedAnswer(storage),
        prepareVoice: createVoiceWork({
          personaReplies,
          storage,
          ...(speech && { speech }),
          port: channel.voiceMessage,
        }),
        llmAdmission,
        llmRecovery: config.llmRecovery,
        ...(answerDocument && { documentAnswer: answerDocument }),
        ...(answerImage && {
          imageAnswer: answerImage,
        }),
        async webSourceAnswer(work) {
          if (work.route?.isGroupChat || work.route?.kind === 'direct_message') {
            const pending = pendingPhotoAnswer(connectedStorage, work.scope, work.jobId);
            const stored = pending.read();
            if (stored) {
              const meme = stored !== 'stale' && stored.answer.localMeme;
              if (!work.route.isGroupChat && !meme && stored !== 'stale') return null;
              const stillCurrent = () =>
                !work.signal.aborted &&
                (meme
                  ? memeCurrent(connectedStorage, work)
                  : !!searchService && work.route?.kind !== 'initiative');
              const verify = async () => {
                if (stored === 'stale' || !stillCurrent()) return false;
                const current = pending.read();
                const persona = await connectedStorage.contextState.persona(work.scope);
                if (
                  !current ||
                  current === 'stale' ||
                  current.answer.persona !== JSON.stringify(persona?.ref ?? null)
                )
                  return false;
                const checkSources = meme
                  ? channel.verifyMemeMessages
                  : channel.verifyRecapMessages;
                const checked = await checkSources(work.scope.chatId, stored.rows, stillCurrent);
                return (
                  stillCurrent() &&
                  stored.rows.every((row) =>
                    checked.some(
                      (entry) =>
                        entry.id === row.id &&
                        entry.outcome === 'confirmed' &&
                        (entry.editedText === null || entry.editedText === row.text),
                    ),
                  )
                );
              };
              if (stored === 'stale' || !work.isCurrent() || !(await verify())) {
                pending.clear();
                return { outcome: 'interrupted' as const };
              }
              return {
                outcome: 'completed' as const,
                result: {
                  kind: 'complete' as const,
                  text: stored.answer.text,
                  summary: createAttemptSummary().snapshot(0),
                },
                foundPhotos: stored.answer.photos,
                ...(meme ? { localMeme: true as const } : { webSources: stored.answer.urls }),
                toolSourceIds: stored.ids,
                verifyToolSources: verify,
                toolResultsCurrent: () =>
                  stillCurrent() && pending.current(stored.ids, stored.answer.digest),
              };
            }
          }
          return null;
        },
        async recapAnswer(work) {
          if (selectDocument) {
            const question = await connectedStorage.contextMessages.get(work.scope, work.messageId);
            if (question && (await selectDocument(work, question))) return null;
          }
          return summaries.answer(work);
        },
        ...(chooseCommand && { commandAnswer: chooseCommand }),
        async questionnaireAnswer(work) {
          return (await answerQuestionnaire(work)) ?? answerSubmitted(work);
        },
        storage,
        logger,
        modelName: config.llm.model,
        tools: applicationTools(
          storage,
          channel,
          authorization,
          auxiliaryClient,
          semantic?.search,
          dependencies.toolMode ?? 'code',
          documents,
          web,
          {
            store: reminderStore(storage),
            privateAvailable: (userId, isCurrent, signal) =>
              channel.reminderDelivery(userId).canWrite({ signal, isCurrent }),
            allowed: async (scope, userId, everyone) =>
              !!authorization &&
              (
                await authorization.check(
                  authorization.context({ scope, userId }),
                  everyone ? 'reminder.group' : 'reminder.manage',
                )
              ).allowed,
            async assign(scope, event, everyone, text, current, cancelId, continueHere) {
              if (everyone) return groupReminders.assign(scope, event, text, current);
              const operations: Promise<unknown>[] = [];
              await reminders.execute(scope, event, current, false, undefined, {
                text,
                ...(cancelId !== undefined && { cancelId }),
                ...(continueHere !== undefined && { continueHere }),
                track: (op) => {
                  operations.push(op);
                },
              });
              await Promise.all(operations);
            },
            async unassigned(scope, userId, inGroup, everyone, current, signal) {
              const guard = { signal, isCurrent: current, allow: async () => current() };
              if (everyone) {
                const decision = await authorization?.check(
                  authorization.context({ scope, userId }),
                  'reminder.group',
                );
                await channel.replyGroupControl(
                  scope,
                  decision?.allowed === false && decision.code === 'forbidden'
                    ? 'Общее напоминание не назначено. Для него нужны права администратора бота в этой беседе или создателя бота.'
                    : unconfirmedGroupReminder,
                  guard,
                );
              } else if (inGroup)
                await channel.replyGroupControl(
                  scope,
                  'Проверьте назначение в личке по команде «/мои напоминания».',
                  guard,
                );
              else
                await channel.replyPrivateControl(
                  userId,
                  'Напоминание не назначено. Можно написать «/напомни мне через 20 минут проверить заявку».',
                  guard,
                );
            },
            async privateReply(userId, text, current, signal) {
              if (current())
                await channel.replyPrivateControl(userId, text, {
                  signal,
                  isCurrent: current,
                  allow: async () => current(),
                });
            },
          },
          imageService,
          meter && config.context.modelContextTokens >= 128_000
            ? deepSeekWindow.maxOutput
            : config.llm.model === 'deepseek-v4.1-flash'
              ? 8192
              : preparation.config.maxOutputTokens,
          channel.verifyMemeMessages,
          {
            personaReplies,
            ...(weather && { weather }),
            responsesPerMinute: config.responseRate.responsesPerMinute,
            observeTaskChoice: (attempt, outcome) =>
              logger.event({ event: 'task_choice', attempt, outcome }, 'info'),
            taskChoiceClient:
              dependencies.taskChoiceClient ??
              dependencies.auxiliaryClient ??
              roleClient('routing'),
            delegationClient: dependencies.delegationClient ?? auxiliaryClient,
            compressionClient: dependencies.client ?? roleClient('compression'),
            delegation:
              dependencies.delegation && dependencies.delegation !== 'trial'
                ? { mode: dependencies.delegation }
                : waitForModel || dependencies.delegation === 'trial'
                  ? { mode: 'trial', profile: services }
                  : { mode: 'baseline' },
          },
        ),
        modelInputLimit: config.context.modelContextTokens - preparation.config.maxOutputTokens,
        tracing: config.tracing,
        limits: dependencies.chatLimits ?? {},
        tokenBudget: true,
        authorWorkControl: true,
        autonomousReplies: true,
        groupReplyGate: true,
        responseRate: config.responseRate,
        waitForModel,
        waitForDelivery: channel.waitForDelivery,
        client: replyClient,
        recapChoiceClient: dependencies.client ?? roleClient('routing'),
        replyWindow,
        replyRemaining: (work) =>
          replyAllowance(
            replyBudget.read(
              work.scope,
              work.route?.isGroupChat ?? group(work.scope.chatId),
              Date.now(),
              work.jobId,
            ),
            work.route?.kind === 'initiative',
          ),
        addressCurrent,
        platform: channel.platform,
        signal,
        preparationTimeoutMs: preparation.config.preparationTimeoutMs,
        postPreparationMarginMs: preparation.config.postPreparationMarginMs,
        onStarted(work) {
          trackActivity(channel.showTyping(work.scope, work));
        },
        prepare: (work) => preparation.prepare(work),
        onSettled: publication.onSettled,
      });
      queue.signal.addEventListener('abort', () => stop('queue_failed'), { once: true });
      if (dependencies.bindService) await startServiceQueue(queue, signal);
      else await queue.start();
      if (signal.aborted) return;
      const acceptedMessages = storage.messages;
      const onAccepted = (scope: ConnectionScope, id: number) => {
        const current = () =>
          !signal.aborted && !!queue?.isRunning() && lifecycle.isAdmissionCurrent(scope);
        trackActivity(
          (async () => {
            const message = await acceptedMessages.get(scope, id);
            if (message?.role === 'user' && current())
              await channel.markRead(scope, message.messageId, current);
          })(),
        );
      };
      const groupReplyGate = createGroupReplyGate({
        observeAddress: (outcome) => logger.event({ event: 'group_address', outcome }, 'info'),
        storage,
        client: dependencies.groupReplyClient ?? createGroupReplyClient(roleClient('gate')),
        admission: llmAdmission,
        current: () => !signal.aborted && (queue?.isRunning() ?? false),
        policy: { limits: chatLimits(dependencies.chatLimits), responseRate: config.responseRate },
        platform: channel.platform,
        scope: lifecycle.admissionScope,
        sessionId: createLlmSessionId('group-reply:' + config.sessionSecret, historyRevision),
        promote(scope, id, kind) {
          const state = queue?.promoteGroupReply?.(scope, id) ?? 'closed';
          if (state === 'queued' && kind === 'name') onAccepted(scope, id);
          return state;
        },
        signal,
      });

      startupFailure = 'vk_failed';
      const commandAuthorization = authorization;
      const ownerId = config.authorization.ownerId;
      const ownerPeer = vkLocalId(ownerId);
      adminRecoveryStore(storage).restoreSending(ownerId);
      const administration = createAdminRecoveryService({
        storage,
        authorization,
        lifecycle,
        ownerId,
        group,
        platform: channel.platform,
        signal,
        delivery: channel.administrationDelivery!,
        terminalReceipt: ownerCommandsStore(storage).recoveryReceipt,
        hasMember: channel.administrationEvidence.hasMember,
      });
      const chatControl = createChatControlHandlers({
        storage,
        authorization,
        lifecycle,
        channel,
        ownerId,
        group,
        signal,
        track: trackPublication,
      });
      const history = createHistoryHandlers({
        storage,
        authorization,
        lifecycle,
        channel,
        ownerId,
        group,
        signal,
        isRunning: queue.isRunning,
        wakeMaintenance: queue.wakeHistoryMaintenance ?? (() => {}),
        track: trackPublication,
      });
      const budget = createTokenBudgetAdministration({
        storage,
        authorization,
        isGroupChat: group,
      });
      serviceReads = createServiceReads({
        lifecycle,
        storage,
        authorization,
        budget,
        ownerId,
        group,
        retentionDays: config.tracing.messageRetentionDays,
      });
      const usage = createUsageCommand({
        channel,
        ownerId,
        signal,
        budget,
      });
      const personal = createPersonalCommands({
        privacy,
        channel,
        lifecycle,
        signal,
        ownerId,
        authorization,
        storage,
        track: trackPublication,
      });
      const profiles = createProfileCommands({
        storage,
        authorization,
        privacy,
        channel,
        lifecycle,
        signal,
        track: trackPublication,
      });
      const passports = createChatPassport({
        storage,
        authorization,
        channel,
        lifecycle,
        signal,
        track: trackPublication,
      });
      const address = createAddressPreferenceHandlers({
        storage,
        channel,
        signal,
        track: trackPublication,
      });
      const botAdministrators = createBotAdminCommands({
        storage,
        authorization,
        lifecycle,
        channel,
        signal,
        ownerId,
        reasonRetentionMs: config.authorization.reasonRetentionDays * 86_400_000,
        track: trackPublication,
      });
      const personas = createPersonaCommands({
        storage,
        authorization,
        channel,
        signal,
        track: trackPublication,
      });
      const ownsQueue = queue.isRunning;
      const execution = commandExecution(storage, () => !signal.aborted && ownsQueue());
      const ownerOptions = {
        execution,
        wakeHistory: queue.wakeHistoryMaintenance ?? (() => {}),
        admin: botAdministrators,
        recovery: administration,
        storage,
        ownerId,
        group,
        signal,
        lifecycle,
        authorization,
        formatControl: chatControl.formatPrivate,
      };
      ownerCommands = createOwnerCommands(ownerOptions);
      const cabinetPath = process.env.BOT_CABINET_SOCKET;
      if (cabinetPath && !signal.aborted) {
        const handle = cabinetOperations({
          storage,
          authorization,
          ownerId,
          group,
          chatTitles: channel.chatTitles,
          memberNames: channel.memberNames,
          adapter: actionAdapter,
          moderate: channel.moderate,
          controlMembers: channel.controlMembers,
          massMention: (chat, requestSignal, current) =>
            channel.massMentionsAllowed(chat, { signal: requestSignal, isCurrent: current }, true),
          responseLimit: config.responseRate.responsesPerMinute,
          commands: ownerCommands,
          execution,
          lifecycle,
        });
        closeCabinet = await maintainCabinetSocket(
          cabinetPath,
          (actor, query, binding, disconnect) =>
            signal.aborted
              ? Promise.resolve({ ok: false, error: 'unavailable' })
              : handle(actor, query, binding, disconnect),
          logger,
          signal,
        );
      }
      const privateMessages = channel.privateMessages(bridgePeer);
      const personalRouting = ownerVkConsent({
        store: bridgeStore,
        messages: privateMessages,
        signal,
        track: trackPublication,
        openClawReady: () => bridge?.ready() ?? false,
        botReady: () =>
          !!queue?.isRunning() &&
          (!queue.llmRecovery || queue.llmRecovery.availability() === 'available') &&
          (!ownerServiceHelpOnly() || !!lifecycle.recoveryCandidate(ownerId)),
        codex: () => codex,
      });
      const codexPath = dependencies.codexSocket ?? process.env.BOT_CODEX_SOCKET;
      if (!externalGateway && codexPath && dependencies.bindService) {
        try {
          codex = await openCodexBridge(codexPath, {
            linkedEpoch: () => bridgeStore.link()?.epoch ?? null,
            notify: personalRouting.notify,
          });
        } catch {
          // Отсутствие отдельного клиента не останавливает приём VK.
        }
      }
      const bridgePath = dependencies.privateBridgeSocket ?? process.env.BOT_PRIVATE_BRIDGE_SOCKET;
      if (!externalGateway && bridgePath && dependencies.bindService) {
        try {
          bridge = await openPrivateBridge(
            bridgePath,
            bridgeStore,
            privateMessages,
            signal,
            undefined,
            personalRouting.openClawTimeout,
          );
        } catch {
          // Нет точки подключения OpenClaw. Выбор другого помощника остаётся доступен.
        }
      }
      if (!externalGateway) personalRouting.resume();
      operator = createOwnerOperator(ownerOptions, {
        issue() {
          if (!bridge?.ready()) throw Error('bridge_unavailable');
          return bridgeStore.issue();
        },
        detach: bridgeStore.detach,
        status: () => ({ linked: !!bridgeStore.link()?.epoch, ready: bridge?.ready() ?? false }),
      });
      const pausedChats = createPausedChatCommands({ channel, lifecycle, ownerId, signal });
      function ownerServiceHelpOnly() {
        try {
          return !controls.read(lifecycle.admissionScope(ownerId)).enabled;
        } catch (error) {
          if (error instanceof StorageError && error.code === 'stale_scope') return false;
          if (error instanceof StorageError && error.code === 'uncertain_connection') return true;
          throw error;
        }
      }
      const chatActions = actionAdapter.actions
        ? installChatActions({
            adapter: actionAdapter,
            storage,
            signal,
            author: `vk:-${config.vk.groupId}`,
            budget: () => queue?.responseBudget,
            current: (scope) =>
              !signal.aborted &&
              !!queue?.isRunning() &&
              group(scope.chatId) &&
              lifecycle.isAdmissionCurrent(scope),
            async admin(scope, userId) {
              const role = await commandAuthorization.role(
                commandAuthorization.context({ scope, userId }),
              );
              if (role.allowed && (role.value === 'owner' || role.value === 'admin')) return true;
              const membership = await actionAdapter.humanMembership?.(scope, signal);
              return (
                !!membership?.complete &&
                membership.members.some((m) => m.userId === userId && m.role === 'admin')
              );
            },
          })
        : undefined;
      const silent =
        chooseCommand &&
        silentCommands({
          storage,
          authorization,
          admission: llmAdmission,
          signal,
          client: dependencies.commandChoiceClient ?? roleClient('routing'),
          sessionId: createLlmSessionId('silent-commands:' + config.sessionSecret, historyRevision),
          modelContextTokens: config.context.modelContextTokens,
          dispatch: (call) =>
            handlers.router
              ? dispatchCommand(handlers.router, config.vk.groupId, call)
              : Promise.resolve(false),
        });
      handlers.router = {
        onSilentRequest(scope, id, current) {
          if (silent) trackActivity(silent(scope, id, current));
        },
        mute: muteHandler(enforcement, signal),
        trackModeration: trackPublication,
        ...(chatActions && { chatActions }),
        transcription,
        storage,
        queue,
        logger,
        ownTaskReply: (scope, message, now) => {
          if (!message.replyToMessageId) return false;
          if (
            authorWork(connectedStorage, scope, message.userId).list(message.replyToMessageId, now)
              .length === 1
          )
            return true;
          const state = taskProgress(
            connectedStorage,
            scope,
            message.userId,
            message.replyToMessageId,
            now,
            'published',
          );
          return (
            typeof state === 'object' &&
            (state.state === 'active' ||
              state.state === 'input' ||
              (state.state === 'ready' && !state.delayed))
          );
        },
        groupReplyGate: groupReplyGate.allowInitiative,
        onAccepted,
        authorization,
        canAnswerQuestionnaire: questionnaireAttempts.canAnswer,
        invitationReply: questionnaireAttempts.invitationReply,
        onInvitationHint(scope, status, user, accepted) {
          const current = () =>
            accepted() &&
            questionnaireAttempts.participating(scope, user) &&
            privacy.profileAllowed(scope, user, Date.now());
          const text = {
            guidance:
              'Чтобы посмотреть свою анкету, отправьте /анкета показать. Для чужой — /анкета показать @участник с упоминанием. Ответы отправьте на свой список вопросов.',
            restart:
              'Список больше не принимает ответы. Просмотр — /анкета показать. Для продолжения отправьте /анкета.',
            warning: 'Ответьте на сообщение с вопросами или отправьте /анкета.',
            pending:
              'Показ вопросов пока не подтверждён. Ответьте на список чуть позже или отправьте /анкета.',
          }[status];
          trackPublication(
            channel.replyGroupControl(scope, text, {
              signal,
              isCurrent: current,
              allow: async () => current(),
            }),
          );
        },
        onQueueFull(scope, messageId, route, guard) {
          trackPublication(publication.queueFull(scope, messageId, route, guard));
        },
        onDecision(decision) {
          profileUpdates.wake();
          if (decision.kind === 'assessment') groupReplyGate.wake();
        },
        onFlood(scope, candidate, isCurrent) {
          trackPublication(publication.flood(scope, candidate, { signal, isCurrent }));
        },
        commandInput: (message) => commandInput(message, config.vk.groupId),
        onConversation(scope, message, result, current) {
          const allowed = () =>
            current() && controls.read(scope).enabled && controls.read(scope).mode !== 'silent';
          const context = commandAuthorization.context({ scope, userId: message.userId });
          const allow = async () =>
            allowed() &&
            (await commandAuthorization.check(context, 'context.self.manage', message.userId))
              .allowed &&
            allowed();
          trackPublication(
            answerConversation({
              storage: connectedStorage,
              scope,
              result,
              signal,
              current: allowed,
              allow,
              selected: message.assistantSelected === true,
              reply: (text, guard) => channel.replyPrivateControl(message.userId, text, guard),
              client: dependencies.client ?? roleClient('compression'),
              meter: () => (request) => services.measure(request).input,
              admission: llmAdmission,
              sessionId: createLlmSessionId(
                'conversation:' + config.sessionSecret,
                historyRevision,
              ),
              modelContextTokens: config.context.modelContextTokens,
            }),
          );
        },
        recognizeCommand: (message, replyToOther, scope) => {
          const conversation = conversationCommand(message);
          if (conversation)
            return {
              action: 'context.self.manage',
              minimumRole: 'member',
              journalLabel: 'Управление личными разговорами',
              conversation,
            };
          if (
            isSaveSubmittedQuestionnaire(message.text) &&
            (message.isMentioned || /^пен[её]к[,\s]/iu.test(message.text.trim()))
          )
            return validSubmittedReply(connectedStorage, scope, message)
              ? { action: 'onboarding.self.manage', minimumRole: 'member', saveProfile: true }
              : helpAction;
          if (unsafeOrder(message, config.vk.groupId)) return helpAction;
          if (recognizesSay(message)) return sayAction;
          const adminCommand = botAdministrators.recognizeGroup(message);
          // Личная команда может содержать закрытую причину отзыва.
          if (adminCommand?.minimumRole === 'owner') return adminCommand;
          return (
            (chatControl.editor.ownsReply(scope, message)
              ? chatControl.editor.recognizeReply(scope, message)
              : null) ??
            (passports.ownsReply(scope, message) ? passports.recognize(scope, message) : null) ??
            questionnaires.recognize(scope, message) ??
            adminCommand ??
            (isCommandHelp(message.text) && addressedSlash(message) ? helpAction : null) ??
            passports.recognize(scope, message) ??
            chatControl.editor.recognizeReply(scope, message) ??
            (isUsageCommand(message.text)
              ? ({ action: 'usage.read', minimumRole: 'owner' } as const)
              : null) ??
            profiles.recognize(message) ??
            groupPersonalCommand(message) ??
            personas.recognize(message) ??
            history.recognize(message) ??
            chatControl.recognize(message, replyToOther) ??
            groupReminders.recognize(message) ??
            reminders.recognize(scope, message) ??
            address.recognize(message) ??
            (message.isGroupChat &&
            message.isBot === false &&
            parseTimezoneCommand(message.text) !== null
              ? { action: 'chat.configure', minimumRole: 'admin' }
              : null) ??
            (addressedSlash(message) &&
            !explicitOrder(message.text) &&
            (message.isGroupChat || topicForgetIntent(message.text).kind !== 'request')
              ? helpAction
              : null)
          );
        },
        identity: (scope, message) =>
          commandAuthorization.context({ scope, userId: message.userId }),
        async executeCommand(context, message, isCurrent, replayOnly, command, isObserving) {
          if (command?.action === 'admin.grant' || command?.action === 'admin.remove')
            return botAdministrators.executeGroup(
              context,
              message,
              isCurrent,
              isObserving ?? isCurrent,
            );
          if (
            chatControl.birthday(message) &&
            !replayOnly &&
            (command?.action === 'chat.configure' || command?.action === 'commands.read') &&
            chatControl.recognize(message, message.replyAddress === 'other')?.action ===
              command.action
          )
            return chatControl.execute(context, message, isCurrent);
          if (command?.action === 'commands.read') {
            if (isQuestionnaireQuestions(message))
              return questionnaires.execute(context, message, isCurrent);
            const role = await commandAuthorization.role(context);
            if (!role.allowed || !isCurrent()) return;
            const state = controls.read(context.scope);
            const current = () => {
              if (!isCurrent()) return false;
              const latest = controls.read(context.scope);
              return latest.enabled === state.enabled && latest.mode === state.mode;
            };
            const currentLocalRole = () =>
              message.isGroupChat &&
              state.enabled &&
              !!storage &&
              !!localChat(storage, message.userId, context.scope);
            const cabinet =
              config.miniAppId && isCommandHelp(message.text) && currentLocalRole()
                ? 'https://vk.com/app' +
                  config.miniAppId +
                  '#' +
                  new URLSearchParams({
                    chat: context.scope.chatId,
                    generation: String(context.scope.generation),
                    section: 'members',
                  })
                : undefined;
            const guard = {
              signal,
              isCurrent: current,
              allow: async () => {
                if (!current()) return false;
                const fresh = await commandAuthorization.role(context);
                return (
                  fresh.allowed &&
                  fresh.value === role.value &&
                  (!cabinet || currentLocalRole()) &&
                  (await commandAuthorization.check(context, 'commands.read')).allowed &&
                  current()
                );
              },
            };
            const input = message.text.trim();
            const text = isSaveSubmittedQuestionnaire(message.text)
              ? submittedQuestionnaireHint
              : unsafeOrder(message, config.vk.groupId)
                ? 'Пришли команду отдельно, без пересылки или обращения к другому человеку.'
                : isCommandHelp(input)
                  ? commandHelp(
                      role.value,
                      message.isGroupChat ? context.scope : undefined,
                      state.enabled,
                      state.mode,
                      message.userId,
                      input,
                      false,
                      cabinet,
                      message.assistantSelected,
                    )
                  : unknownHint(
                      input,
                      message.isGroupChat &&
                        questionnaireProgress
                          .participant(context.scope, message.userId)
                          .current(Date.now())?.state === 'active',
                    );
            trackPublication(
              message.isGroupChat
                ? channel.replyGroupControl(
                    context.scope,
                    text,
                    isSaveSubmittedQuestionnaire(input)
                      ? {
                          ...guard,
                          replyToMessageId: message.messageId,
                          replyAuthor: message.userId,
                        }
                      : guard,
                  )
                : channel.replyPrivateControl(message.userId, text, guard),
            );
            return;
          }
          if (
            command?.action === 'chat.onboarding.configure' &&
            chatControl.editor.recognizeReply(context.scope, message)
          )
            return chatControl.editor.reply(context, message, isCurrent);
          if (
            command?.action === 'chat.passport.edit' &&
            passports.recognize(context.scope, message)
          )
            return passports.execute(context, message, isCurrent);
          if (questionnaires.recognize(context.scope, message))
            return questionnaires.execute(context, message, isCurrent);
          if (passports.recognize(context.scope, message))
            return passports.execute(context, message, isCurrent);
          if (chatControl.editor.recognizeReply(context.scope, message))
            return chatControl.editor.reply(context, message, isCurrent);
          if (profiles.recognize(message)) return profiles.group(context.scope, message, isCurrent);
          if (personas.recognize(message)) return personas.execute(context, message, isCurrent);
          if (groupPersonalCommand(message)) {
            const peerId = vkLocalId(context.scope.chatId),
              authorId = vkLocalId(context.userId);
            if (peerId !== undefined && authorId !== undefined)
              await personal(
                {
                  peerId,
                  authorId,
                  text: message.text,
                  cmid: Number(message.messageId),
                  reply: undefined,
                  hasForwarded: message.hasForwarded === true,
                },
                () => isCurrent() && lifecycle.isAdmissionCurrent(context.scope),
              );
            return;
          }
          if (history.recognize(message))
            return history.execute(context, message, isCurrent, replayOnly);
          if (command?.action === 'reminder.group')
            return groupReminders.assign(context.scope, message, '', isCurrent);
          if (command?.action === 'reminder.manage')
            return reminders.execute(
              context.scope,
              message,
              isCurrent,
              replayOnly,
              command.reminderReply,
            );
          if (address.recognize(message)) return address.execute(context.scope, message, isCurrent);
          const input = parseTimezoneCommand(message.text);
          if (input === null) return chatControl.execute(context, message, isCurrent, isObserving);
          const timezone = canonicalTimezone(input);
          const decision = timezone
            ? await commandAuthorization.setTimezone(context, timezone, isCurrent)
            : await commandAuthorization.check(context, 'chat.configure');
          if (!decision.allowed || !isCurrent()) return;
          const text = timezone
            ? `Часовой пояс сохранён: ${timezone}.`
            : 'Укажите часовой пояс, например /часовой-пояс Europe/Moscow.';
          const current = () =>
            isCurrent() && (!timezone || controls.read(context.scope).timezone === timezone);
          trackPublication(
            channel.replyGroupControl(context.scope, text, {
              signal,
              isCurrent: current,
              allow: async () =>
                current() &&
                (await commandAuthorization.check(context, 'chat.configure')).allowed &&
                current(),
            }),
          );
        },
      };
      const router = createMessageRouter(handlers.router);
      readyTimer = setTimeout(() => stop('ready_timeout'), dependencies.readyTimeoutMs ?? 45_000);
      handlers.service = {
        membership(scope, userId, present, messageId, at) {
          lifecycle.observeAdminMembership(scope, userId, present, messageId, at);
        },
        command(message, isCurrent) {
          if (isVkGroupChat(message.peerId) && message.authorId > 0) {
            try {
              const scope = lifecycle.admissionScope(vkChatId(message.peerId));
              if (
                restricted(
                  enforcement.storage,
                  scope,
                  vkChatId(message.authorId),
                  'mute',
                  message.timestamp,
                )
              )
                return undefined;
            } catch (error) {
              // До первого подтверждения беседы или во время сверки действующей области приёма ещё нет.
              if (
                !(error instanceof StorageError) ||
                !['stale_scope', 'uncertain_connection'].includes(error.code)
              )
                throw error;
            }
          }

          const administratorCommand = botAdministrators.privateCommand(message, isCurrent);
          if (administratorCommand) return administratorCommand;
          if (
            isCommandHelp(message.text) &&
            message.peerId === ownerPeer &&
            message.authorId === ownerPeer &&
            ownerPeer !== undefined &&
            ownerPeer > 0 &&
            !isVkGroupChat(ownerPeer) &&
            !message.isMentioned &&
            !message.hasReply &&
            !message.hasForwarded &&
            !message.attachments.length &&
            ownerServiceHelpOnly()
          ) {
            return channel.replyPrivateControl(
              ownerId,
              commandHelp('owner', undefined, false, 'silent', ownerId, message.text),
              { signal, isCurrent, allow: async () => isCurrent() && ownerServiceHelpOnly() },
            );
          }
          if (
            passports.beforePersonalCommands(message) ||
            chatControl.editor.beforePersonalCommands(message)
          )
            return undefined;
          const passportAction = passports.privateCommand(message);
          if (passportAction) return passportAction;
          const profileAction = profiles.private(message, isCurrent);
          if (profileAction) return profileAction;
          const personalAction = !isVkGroupChat(message.peerId) && personal(message, isCurrent);
          if (personalAction) return personalAction;
          const command = parseAdminRecoveryCommand(message.text);
          if (!command)
            return (
              pausedChats(message, isCurrent) ??
              usage(message, isCurrent) ??
              history.privateCommand(message, isCurrent) ??
              chatControl.privateCommand(message, isCurrent)
            );
          if (
            message.peerId !== ownerPeer ||
            message.authorId !== ownerPeer ||
            message.isMentioned ||
            message.reply ||
            ownerPeer === undefined ||
            ownerPeer <= 0 ||
            isVkGroupChat(ownerPeer)
          )
            return Promise.resolve();
          return administration.handle(ownerId, command, message.cmid, isCurrent);
        },
      };
      poll = channel.startRouted(router, undefined, handlers.service);
      void poll.then(
        () => stop('vk_failed'),
        () => stop('vk_failed'),
      );
    } catch (error) {
      stop(error instanceof QueueError && error.code === 'owned' ? 'queue_owned' : startupFailure);
    }
  })();

  const cleanup = (async () => {
    await stopping.promise;
    await startup;
    const results = await Promise.allSettled([
      closeCabinet?.(),
      codex?.close(),
      queueStop ?? queue?.stop(input.signal),
      poll,
      transcriptionWork,
      introductionWork,
      administrationWork,
      membershipWork,
      reminderWork,
      birthdayWork,
      recheckWork,
      greetingWork,
      profileUpdateWork,
      groupReplyWork,
      semanticWork,
      localEncoder?.close(),
      summaryWork,
      recapRecoveryWork,
      ...activity,
    ]);
    input.abort();
    while (publications.size) await Promise.allSettled(publications);
    if (mastra) results.push(...(await Promise.allSettled([mastra.shutdown()])));
    authorization?.dispose();
    try {
      closeDocumentWorkspace?.();
      await storage?.close();
    } catch {
      return reason ?? 'stop_failed';
    }
    return (
      reason ?? (results.some((result) => result.status === 'rejected') ? 'stop_failed' : null)
    );
  })();

  try {
    return await Promise.race([cleanup, deadline.promise]);
  } finally {
    releaseService?.();
    clearTimeout(stopTimer);
    externalSignal.removeEventListener('abort', stopFromSignal);
  }
}
