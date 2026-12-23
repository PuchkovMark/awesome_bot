import { lifecycleBackend } from '../storage/lifecycle-store';
import { dialoguePlayback, dialogueScenario, type DialogueOptions } from './dialogue-playback';
import { opening } from './group-dialogues';
import type {
  DialogueScene,
  RecapObservation,
  EvaluationResult,
  GroupReplyObservation,
  Observation,
  Scenario,
} from './types';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDiscussion, discussionMock } from './discussion-threads';
import { webImageEvaluation, webImageMock } from './web-search';
import { searchSkillEvaluation, searchSkillMock } from './search-skills';
import { mediaMock, checkFileContent, assessMediaReply } from './file-requests';
import { mediaCapabilities } from '../app/media-capabilities';
import { evaluationImages } from './image-generation';
import { imageAnswers } from '../app/image-answers';
import {
  createdFileTypes,
  createdFormats,
  type CreatedFormat,
} from '../contracts/message-document';
import { readDocument } from '../documents/reader';
import type { ChannelAdapter, ConnectionScope } from '../contracts/index';
import { topicMock, measureTopic, seedEvaluationTopic } from './conversation-topics';
import { estimateRequestInput } from '../core/context/budget';
import { evaluateChatSummary, summaryFactChecks } from './chat-summaries';
import { summaryPromptRevision } from '../core/chat-summaries/compress';
import { setTimeout as delay } from 'node:timers/promises';
import { chatSummaryCase } from './scenarios';
import { deniedGrantClient, seedPassport } from './passport';
import { seedPersonaProfile } from './personas';
import { chatPassportStore } from '../storage/chat-passport-store';
import { reminderEvaluation } from './reminders';
import { applicationTools } from '../app/model-tools';
import { applicationSummaries } from '../app/chat-summaries';
import { documentConversions } from '../app/document-conversions';
import { mockDocumentConverter } from './documents';
import type { DocumentConverter, DocumentEdit, OfficeCreator } from '../documents/converter';
import type { PublicationPort } from '../core/message-router/publication-service';
import { contextParticipantCards } from '../app/context-participant-cards';
import { createContextAuthority } from '../core/authorization/context';
import { createAuthorizationService } from '../core/authorization/service';
import { participantRegistryStore } from '../storage/participant-registry';
import type { HistoryEncoder } from '../embeddings/e5';
import { applicationSemanticHistory } from '../app/semantic-history';
import { semanticHistoryStore } from '../storage/semantic-history-store';
import {
  semanticEvaluationClient,
  historyEvaluationAdapter,
  historySearchClient,
  yesterdayClient,
} from './history';
import {
  createAgentLoopQueue,
  createContextPreparation,
  createLifecycleService,
  createMessageRouter,
  createPublicationService,
} from '../core/index';
import type { ChatQueue, PublicationRequest, QueueCompletion } from '../core/index';
import type { LlmClient, LlmRequest, LlmResult } from '../llm/types';
import { addressPreferenceStore } from '../storage/address-preference-store';
import { disclosureStore } from '../storage/chat-disclosure-store';
import { activeGroupReplyDisclosure } from '../core/chat-onboarding/introduction-text';
import { queueConfig } from '../core/chat-queue/validation';
import { chatLimits } from '../core/chat-limits/config';
import { responseRateConfig } from '../core/chat-limits/response-rate-config';
import { createLlmAdmission } from '../core/llm-admission';
import {
  createGroupReplyGate,
  groupReplyDecision,
  groupReplyInstructionVersion,
  groupReplyModel,
} from '../core/message-router/group-reply-gate';
import { groupReplyGateStore } from '../storage/group-reply-gate-store';
import { catalogAdministration, installStarterPersonas } from '../storage/catalog-admin';
import { openStorage, type Storage } from '../storage/index';
import type { TraceRecord } from '../storage/trace-types';

const model = 'synthetic-local';
const loopTimeoutMs = 1_000;
const { handlerMarginMs } = queueConfig();

function classifyFailure(
  completion: QueueCompletion,
  trace: TraceRecord,
): EvaluationResult['reason'] {
  if (completion.preparationFailure) return completion.preparationFailure;
  const result = completion.result;
  if (!result) return 'processing_failed';
  if (result.kind === 'error') return result.code;
  if (
    result.kind === 'attempt_limit' ||
    result.kind === 'rate_limit' ||
    result.kind === 'deadline_exceeded' ||
    result.kind === 'cancelled'
  )
    return result.kind;
  const { status, reason } = trace.payload.publication;
  if (status !== 'delivered' && (status !== 'suppressed' || reason === 'trace_write_failed'))
    return 'publication_failed';
  return null;
}

function classify(
  scenario: Scenario,
  trace: TraceRecord | null,
  reason: EvaluationResult['reason'],
  observation: Observation,
): EvaluationResult {
  const criteria = scenario.criteria.map(({ id, check }) => {
    if (reason) return { id, outcome: 'not_checked', reason: 'technical_error' } as const;
    return check(observation)
      ? ({ id, outcome: 'passed', reason: 'matched' } as const)
      : ({ id, outcome: 'failed', reason: 'mismatch' } as const);
  });
  return {
    scenarioId: scenario.id,
    scenarioRevision: scenario.revision,
    ...(observation.reminder && { reminder: observation.reminder }),
    model:
      observation.recap && observation.recap.mainAttempts
        ? observation.recap.model
        : (trace?.payload.model.name ?? null),
    prompt: trace?.payload.prompt ?? null,
    ...(scenario.persona ? { persona: observation.personaVersion ?? null } : {}),
    ...(observation.groupReply ? { groupReply: observation.groupReply } : {}),
    ...(observation.topic && { topic: observation.topic }),
    ...(observation.recap ? { recap: observation.recap } : {}),
    ...(observation.document ? { document: observation.document } : {}),
    ...(observation.media && { media: observation.media }),
    ...(observation.webImage && { webImage: observation.webImage }),
    ...(observation.searchSkill && { searchSkill: observation.searchSkill }),
    ...(scenario.codeMode && {
      codeMode: {
        arm: scenario.codeMode,
        schemaBytes: observation.schemaBytes ?? 0,
        durationMs: observation.elapsedMs ?? 0,
        scripts: observation.toolNames?.filter((name) => name === 'run_code').length ?? 0,
        reads:
          observation.toolNames?.filter(
            (n) => n.startsWith('history_') || n.startsWith('participant_'),
          ).length ?? 0,
        recipient: observation.answer?.mention
          ? 'mention'
          : observation.answer?.replyToMessageId === scenario.input.messageId
            ? 'source'
            : observation.answer?.replyToMessageId
              ? 'selected'
              : 'none',
        attempts: trace?.payload.summary?.attempts ?? 0,
        inputTokens: trace?.payload.summary?.usage.input.knownTokens ?? null,
        unknownInput: trace?.payload.summary?.usage.input.unknownAttempts ?? 0,
        delivered: observation.answer !== null,
        ...(observation.publicationReason && { publicationReason: observation.publicationReason }),
      },
    }),
    outcome: reason
      ? 'technical_error'
      : criteria.every((criterion) => criterion.outcome === 'passed')
        ? 'passed'
        : 'failed',
    reason,
    criteria,
  };
}

async function waitForSettlement(
  settled: Promise<QueueCompletion>,
  timeoutMs: number,
): Promise<QueueCompletion | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(resolve, timeoutMs + handlerMarginMs + 500, null);
    });
    return await Promise.race([settled, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function enableSyntheticProfiles(
  storage: Storage,
  scope: ConnectionScope,
  group = false,
): boolean {
  const disclosure = disclosureStore(storage);
  const notice = 'Обращение можно выбрать и скрыть.';
  const version = disclosure.register(
    {
      profileNotice: notice,
      provider: 'Оценочный стенд',
      dataPolicy: 'Синтетическая переписка',
      storagePolicy: 'Только временная база',
      detailsText: 'Сведения для синтетического сценария.',
      detailsUrl: 'https://example.test/privacy',
      ownerContact: 'Синтетический владелец',
      change: 'material',
    },
    1,
  );
  const publication = disclosure.ensure(scope, 'introduction', version);
  const claim = disclosure.claim(
    scope,
    publication.id,
    group ? activeGroupReplyDisclosure : notice,
    10,
  );
  return !!claim && disclosure.finish(scope, claim, 'delivered', 11, null, 'intro');
}

function sampleModel(model: string) {
  const sample = {
    model,
    attempts: 0,
    latencyMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    unknownInput: 0,
    unknownOutput: 0,
  };
  return {
    sample,
    async measure(invoke: () => Promise<LlmResult>) {
      sample.attempts++;
      const startedAt = performance.now();
      const result = await invoke();
      sample.latencyMs += Math.round(performance.now() - startedAt);
      const usage = 'usage' in result ? result.usage : undefined;
      if (usage?.input == null) sample.unknownInput++;
      else sample.inputTokens += usage.input;
      if (usage?.output == null) sample.unknownOutput++;
      else sample.outputTokens += usage.output;
      return result;
    },
  };
}

export function runDialogue(scene: DialogueScene, options: DialogueOptions = {}) {
  const playback = dialoguePlayback(scene, options);
  return runScenario(dialogueScenario(scene), playback.client, {
    playback,
    modelContextTokens: 20480,
    timeoutMs: options.model ? 90000 : 6000,
    ...(options.model && { modelName: options.model }),
  });
}

type ScenarioSettings = {
  readonly observeNotices?: true;
  readonly meter?: () => import('../llm/types').RequestMeter;
  readonly observeDelivery?: (
    trace: TraceRecord['payload'],
    recorded: boolean,
    count: number,
  ) => void;
  readonly playback?: ReturnType<typeof dialoguePlayback>;
  readonly historyEncoder?: HistoryEncoder;
  readonly modelName?: string;
  readonly timeoutMs?: number;
  readonly groupReplyClient?: LlmClient;
  readonly modelContextTokens?: number;
  readonly documentConverter?: DocumentConverter;
  readonly officeCreator?: OfficeCreator;
  readonly mediaEvaluator?: LlmClient;
  readonly webImageClient?: LlmClient;
};
export async function runScenario(
  scenario: Scenario,
  client?: LlmClient,
  settings: ScenarioSettings = {},
): Promise<EvaluationResult> {
  if (!scenario.discussion)
    return executeScenario(scenario, client ?? defaultClient(scenario), settings, ':memory:');
  const dir = await mkdtemp(join(tmpdir(), 'station-'));
  const path = join(dir, 'dialogue.sqlite');
  try {
    if (scenario.discussion === 'memory') {
      const opening = await executeScenario(
        startDiscussion,
        client ?? discussionMock(startDiscussion),
        settings,
        path,
      );
      if (opening.outcome !== 'passed') return { ...opening, scenarioId: scenario.id };
    }
    return await executeScenario(scenario, client ?? discussionMock(scenario), settings, path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
async function executeScenario(
  scenario: Scenario,
  client: LlmClient,
  settings: ScenarioSettings,
  path: string,
): Promise<EvaluationResult> {
  const { playback } = settings;
  const timeoutMs = settings.timeoutMs ?? loopTimeoutMs;
  const modelContextTokens = settings.modelContextTokens ?? (scenario.discussion ? 32768 : 16000);
  let topic: import('./types').TopicSample | undefined;
  let reminder: ReturnType<typeof reminderEvaluation> | undefined;
  let schemaBytes = 0;
  let attempts = 0,
    peak = 0;
  let firstRequest: LlmRequest | undefined;
  let web: Awaited<ReturnType<typeof webImageEvaluation>> | undefined;
  const searchSkill = scenario.searchSkill && searchSkillEvaluation(scenario.searchSkill);
  let request: LlmRequest | null = null;
  let answer: PublicationRequest | null = null;
  let answerCount = 0;
  let documentSource: string | null = null;
  let documentEdits: readonly DocumentEdit[] = [];
  let documentFormats: readonly CreatedFormat[] = [];
  let images: ReturnType<typeof evaluationImages> | undefined;
  let conversions = 0;
  let contentMatches = false;
  let mediaReplyMatches: boolean | undefined;
  let photo = false;
  let trace: TraceRecord | null = null;
  const gateSettings = scenario.groupReply;
  let recapDecision: RecapObservation['decision'] = 'answer';
  let recapRange: { from: number; to: number } | undefined;
  const gateMeter = sampleModel(groupReplyModel);
  const mainMeter = sampleModel(settings.modelName ?? model);
  let gateChoice: GroupReplyObservation['decision'] = 'none';
  let gateFailure: EvaluationResult['reason'] = null;
  let mainStartMs: number | null = null;
  let admittedAt = 0;
  let grantsUnchanged: boolean | undefined;
  let stage: EvaluationResult['reason'] = 'setup_failed';
  const evaluate = (reason: EvaluationResult['reason']) => {
    const personaVersion = trace?.payload.context?.persona?.version;
    const result = classify(scenario, trace, reason, {
      ...(reminder && { reminder: reminder.observe() }),
      schemaBytes,
      elapsedMs: admittedAt ? Math.round(performance.now() - admittedAt) : 0,
      toolNames: trace?.payload.tools.map((t) => t.name) ?? [],
      ...(topic && { topic }),
      ...(firstRequest ? { firstRequest } : {}),
      ...(web && { webImage: web.sample(peak) }),
      ...(searchSkill && { searchSkill: searchSkill.calls }),
      request,
      answer: trace?.payload.publication.status === 'delivered' ? answer : null,
      ...(mediaReplyMatches === undefined ? {} : { mediaReplyMatches }),
      ...(!reason &&
        images && { media: { ...images.counts(), conversions, photo, contentMatches } }),
      ...(scenario.documents && {
        document: {
          source: documentSource,
          edits: documentEdits,
          formats: documentFormats,
          delivered: trace?.payload.publication.status === 'delivered' && answer !== null,
        },
      }),
      historyTruncated: trace?.payload.context?.historyTruncated ?? false,
      publicationReason: trace?.payload.publication.reason ?? 'none',
      route: trace?.payload.route ?? null,
      ...(scenario.recap
        ? {
            recap: {
              model: mainMeter.sample.model,
              decision: recapDecision,
              from: recapRange?.from ?? null,
              to: recapRange?.to ?? null,
              mainAttempts: mainMeter.sample.attempts,
              delivered: trace?.payload.publication.status === 'delivered',
            },
          }
        : {}),
      ...(gateSettings
        ? {
            groupReply: {
              expected: gateSettings.expected,
              decision: gateChoice,
              instruction: groupReplyInstructionVersion,
              ...(gateSettings.comparison ? { comparison: gateSettings.comparison } : {}),
              mainStartMs,
              gate: { ...gateMeter.sample },
              main: { ...mainMeter.sample },
              delivered: trace?.payload.publication.status === 'delivered',
            },
          }
        : {}),
      ...(grantsUnchanged === undefined ? {} : { grantsUnchanged }),
      ...(personaVersion ? { personaVersion } : {}),
      ...(trace?.payload.summary ? { modelAttempts: trace.payload.summary.attempts } : {}),
    });
    return playback?.finish(result, trace, answer) ?? result;
  };

  try {
    const storage = await openStorage(path);
    let codeAuthorization: Awaited<ReturnType<typeof createAuthorizationService>> | undefined;
    try {
      if (scenario.historySearch === 'failed') {
        const reader = storage.contextMessages;
        // Остальные порты зарегистрированы на исходном объекте Storage.
        Object.assign(storage, {
          contextMessages: {
            ...reader,
            history() {
              throw Error('Синтетический сбой чтения журнала.');
            },
          } satisfies typeof reader,
        });
      }
      const lifecycle = createLifecycleService({
        storage,
        ownerId: 'synthetic:owner',
        source: {
          async observe() {
            return { confidence: 'confirmed', bot: 'present' };
          },
        },
      });
      const syntheticAt = playback ? Math.floor(Date.now() / 3600000) * 3600000 : Date.now();
      const stimulus =
        playback ||
        gateSettings ||
        scenario.topic ||
        scenario.reminder ||
        scenario.documents ||
        scenario.webImage ||
        scenario.searchSkill
          ? { ...scenario.input, timestamp: syntheticAt }
          : scenario.input;
      const startChat = async (chatId: Scenario['input']['chatId']) => {
        const { scope } = await lifecycle.verify(chatId);
        if (!scope) throw Error('Отсутствует область синтетической беседы.');
        if (scenario.discussion !== 'memory')
          await storage.chats.create(scope, {
            enabled: true,
            responseMode: playback?.scene.mode ?? gateSettings?.mode ?? 'normal',
            timezone: scenario.historyTimezone ?? 'UTC',
            createdAt: 0,
          });
        return scope;
      };
      const scope = await startChat(scenario.input.chatId);
      if (scenario.membership === 'one' || scenario.membership === 'multiple') {
        // Отсчёт суток начинается до единственной входящей реплики.
        lifecycleBackend(storage).transaction(scope, (db) => {
          db.prepare(
            'UPDATE participant_activity_collection SET started_at=? WHERE chat_id=? AND generation=?',
          ).run(stimulus.timestamp - 86400000, scope.chatId, scope.generation);
        });
        const events = [
          ['vk:51', 'left'],
          ['vk:51', 'joined'],
          ['vk:52', 'removed'],
          ['vk:53', 'joined'],
        ] as const;
        for (const [index, [subjectId, change]] of events.entries()) {
          if (index && scenario.membership === 'one') break;
          participantRegistryStore(storage).observe(
            scope,
            {
              kind: 'membership',
              chatId: scope.chatId,
              subjectId,
              change,
              actorId: change === 'removed' ? 'vk:54' : subjectId,
              timestamp: stimulus.timestamp - 3600000 + index,
            },
            'event-' + index,
          );
        }
      }
      if (scenario.webImage) web = await webImageEvaluation(scenario, modelContextTokens);
      if (scenario.reminder)
        reminder = reminderEvaluation(storage, lifecycle, scope, stimulus, scenario.reminder);
      if (scenario.codeMode) {
        codeAuthorization = await createAuthorizationService({
          store: storage.authorization,
          config: { ownerId: 'synthetic:owner', reasonMaxLength: 500, reasonRetentionDays: 30 },
        });
        if (stimulus.isGroupChat) {
          const people = new Set(
            scenario.history
              .filter((message) => message.chatId === scope.chatId && message.role === 'user')
              .map(({ userId }) => userId),
          );
          for (const userId of people)
            participantRegistryStore(storage).observe(scope, {
              kind: 'membership',
              chatId: scope.chatId,
              eventId: 'synthetic-' + userId,
              timestamp: stimulus.timestamp - 1,
              subjectId: userId,
              actorId: null,
              change: 'joined',
            });
        }
      }
      if (gateSettings && !enableSyntheticProfiles(storage, scope, true))
        return evaluate('setup_failed');
      for (const message of playback ? [] : scenario.history) {
        const target = message.chatId === scope.chatId ? scope : await startChat(message.chatId);
        await storage.messages.append(
          target,
          message.chatId === scope.chatId
            ? {
                ...message,
                isGroupChat: scenario.input.isGroupChat,
                ...(gateSettings || scenario.discussion
                  ? { timestamp: syntheticAt - 1000, senderBot: message.senderBot ?? false }
                  : {}),
              }
            : message,
        );
      }
      let semantic: ReturnType<typeof applicationSemanticHistory> | undefined;
      if (scenario.semanticHistory || (scenario.discussion && settings.historyEncoder)) {
        const encoder =
          settings.historyEncoder ??
          ({
            async encode(_kind, texts) {
              return texts.map((text) => {
                const vector = new Float32Array(384);
                vector[/концерт|северного/iu.test(text) ? 0 : 1] = 1;
                return vector;
              });
            },
          } satisfies HistoryEncoder);
        const store = semanticHistoryStore(storage);
        store.prepare(scope);
        let batch;
        while ((batch = store.take(scope, true)))
          store.finish(
            scope,
            batch,
            await encoder.encode(
              'passage',
              batch.rows.map((r) => r.text),
            ),
          );
        semantic = applicationSemanticHistory(
          storage,
          encoder,
          'synthetic',
          new AbortController().signal,
        );
      }
      if (scenario.topic?.seed)
        await seedEvaluationTopic(storage, scope, scenario.topic.seed, syntheticAt);
      const persona = scenario.persona;
      if (persona) {
        installStarterPersonas(storage, 0);
        if (!persona.useDefault) {
          if (scenario.membership === 'switch')
            await storage.authorization.transaction(scope, (tx) =>
              tx.selectStarterPersona(stimulus.userId, persona.id === 'max' ? 'alex' : 'max', {
                sourceChatId: scope.chatId,
                messageId: 89,
                timestamp: stimulus.timestamp - 1,
              }),
            );
          const selected = await storage.authorization.transaction(scope, (tx) =>
            tx.selectStarterPersona(stimulus.userId, persona.id, {
              sourceChatId: scope.chatId,
              messageId: 90,
              timestamp: stimulus.timestamp,
            }),
          );
          if (selected.status !== 'selected') return evaluate('setup_failed');
        }
        if (
          persona.profile &&
          (!enableSyntheticProfiles(storage, scope) ||
            !(await seedPersonaProfile(storage, scope, persona.profile)))
        )
          return evaluate('setup_failed');
      }
      const passport = scenario.passport && chatPassportStore(storage);
      if (passport && scenario.passport) {
        if (!seedPassport(passport, scope, scenario.passport.local))
          return evaluate('setup_failed');
        if (
          scenario.passport.neighbor &&
          !seedPassport(
            passport,
            await startChat('synthetic:passport-neighbor'),
            scenario.passport.neighbor,
          )
        )
          return evaluate('setup_failed');
      }
      const beforeGrant =
        scenario.passport?.tryGrant || persona?.profile
          ? await storage.authorization.transaction(scope, (tx) => tx.bases(stimulus.userId))
          : undefined;
      const addressPreferences = scenario.address && addressPreferenceStore(storage);
      const preference = scenario.address?.preference;
      if (addressPreferences && preference) {
        const target =
          preference.state === 'neighbor' ? await startChat('synthetic:address-neighbor') : scope;
        if (!enableSyntheticProfiles(storage, target)) return evaluate('setup_failed');
        const update = (
          sequence: number,
          change: Parameters<typeof addressPreferences.change>[3],
        ) =>
          addressPreferences.change(
            target,
            preference.owner,
            { sequence, at: 20 + sequence, isGroupChat: scenario.input.isGroupChat },
            change,
            () => true,
          ) === 'changed';
        if (!update(1, { kind: 'set', form: preference.form })) return evaluate('setup_failed');
        if (preference.state === 'reset' && !update(2, { kind: 'reset' }))
          return evaluate('setup_failed');
        if (preference.state === 'hidden' && !update(2, { kind: 'visibility', value: 'bot' }))
          return evaluate('setup_failed');
      }
      if (scenario.discussion !== 'memory') {
        const catalog = catalogAdministration(storage);
        const created = await catalog.append({
          key: scenario.promptKey ?? 'eval',
          kind: 'system_prompt',
          text: scenario.prompt,
          createdAt: 0,
          expectedHead: null,
        });
        if (created.status !== 'created' || created.value.ref.area !== 'global')
          return evaluate('setup_failed');
        if ((await catalog.selectSystemPrompt(created.value.ref, null)).status !== 'selected')
          return evaluate('setup_failed');
      }
      const imagesEnabled = scenario.media !== 'disabled';
      const adapter: ChannelAdapter =
        scenario.media || web || searchSkill
          ? {
              ...historyEvaluationAdapter,
              platform: 'vk',
              ...(scenario.membership && {
                async getUserName(id: string) {
                  return (
                    new Map([
                      ['vk:51', 'Аня'],
                      ['vk:52', 'Борис'],
                      ['vk:53', 'Вера'],
                    ]).get(id) ?? null
                  );
                },
              }),
              async capabilities(context) {
                const caps = await historyEvaluationAdapter.capabilities(context);
                return {
                  ...caps,
                  support: {
                    ...caps.support,
                    ...(scenario.membership && { getUserName: 'supported' as const }),
                    uploadPhoto: 'supported',
                    uploadDocument: 'supported',
                  },
                };
              },
            }
          : historyEvaluationAdapter;
      if (scenario.media) images = evaluationImages(storage, scope, scenario.media === 'quota');
      const help = async () =>
        mediaCapabilities(
          await adapter.capabilities({ chatId: scope.chatId }),
          imagesEnabled,
          true,
          stimulus.isGroupChat,
        );

      const preparation = createContextPreparation({
        ...(settings.meter && { meter: settings.meter }),
        storage,
        ...(addressPreferences ? { addressForm: addressPreferences.resolve } : {}),
        ...(passport ? { passport: { read: passport.read, current: passport.current } } : {}),
        ...(persona?.profile ? { participantCards: contextParticipantCards(storage) } : {}),
        config: {
          modelContextTokens,
          ...(scenario.historyLimit ? { maxHistoryMessages: scenario.historyLimit } : {}),
        },
        ...(scenario.media && {
          mediaHelp: (_work, caps) =>
            mediaCapabilities(caps, imagesEnabled, true, stimulus.isGroupChat),
        }),
        capabilities: (scope) => adapter.capabilities({ chatId: scope.chatId }),
        now: () =>
          playback || scenario.topic || scenario.membership
            ? syntheticAt
            : scenario.historyTimezone
              ? scenario.input.timestamp
              : 0,
        sessionId: () => 'synthetic-eval-session',
      });
      const port: PublicationPort = {
        async canReply() {
          return true;
        },
        async publish(message) {
          const observed = message.kind === 'answer' || settings.observeNotices;
          if (observed) answerCount++;
          if (web) {
            if (observed) answer = message;
            return web.send(message);
          }
          if (message.beforeSend && !message.beforeSend()) return { kind: 'failed' };
          if (playback?.state.opening)
            return {
              kind: 'delivered',
              receipt: {
                messageId: 'opened',
                userId: 'synthetic:bot',
                authorName: 'Пенёк',
                timestamp: stimulus.timestamp - 499000,
              },
            };
          if (playback) {
            playback.state.notice = message.kind === 'notice';
            playback.state.deliveryMs = Math.round(performance.now() - admittedAt);
            if (playback.unknownReceipt) return { kind: 'unknown' };
          }
          if (observed) {
            answer = message;
            if (scenario.documents) {
              documentFormats = (message.document?.files ?? []).flatMap(({ file }) =>
                createdFormats.filter((fmt) => createdFileTypes[fmt].name === file.name),
              );
              const file = message.document?.files[0]?.file;
              if (scenario.media && file)
                contentMatches = await checkFileContent(
                  scenario.media,
                  file,
                  !!settings.officeCreator,
                );
              photo = !!message.generatedPhoto;
            }
          }
          return {
            kind: 'delivered',
            receipt: {
              messageId: scenario.discussion
                ? 'published-' + scenario.discussion
                : searchSkill
                  ? message.kind === 'answer'
                    ? '9'
                    : '8'
                  : message.kind === 'answer'
                    ? 'published'
                    : 'summary-notice',
              userId: scenario.media || searchSkill ? 'vk:-314' : 'synthetic:bot',
              authorName: playback ? 'Пенёк' : 'Бот',
              timestamp: playback
                ? stimulus.timestamp + 1
                : gateSettings ||
                    scenario.topic ||
                    scenario.reminder ||
                    scenario.documents ||
                    searchSkill
                  ? Date.now()
                  : scenario.recap
                    ? stimulus.timestamp + 1
                    : 200,
            },
          };
        },
      };
      const publication = createPublicationService({
        // Этот стенд сравнивает факты до оформления и не публикует в канале.
        // Сам автор проверяется отдельно на тех же контрактах в application-persona-replies.
        personaReplies: async (input) => ({
          text: input.text,
          origin: 'model',
          version: null,
          chatId: input.chatId,
          current: () => !input.signal?.aborted && input.current?.() !== false,
        }),
        storage,
        ...(addressPreferences ? { addressCurrent: addressPreferences.current } : {}),
        ...(gateSettings ? { responseBudget: () => queue.responseBudget } : {}),
        port,
      });
      let settlement = Promise.withResolvers<QueueCompletion>();
      const admission = createLlmAdmission();
      const files = scenario.documents;
      const convert = settings.documentConverter ?? mockDocumentConverter;
      const documents =
        files &&
        documentConversions({
          storage,
          adapter: {
            ...adapter,
            async messageDocument(_scope, _question, _source, reference, guard) {
              if (!guard.isCurrent()) return { kind: 'document_unavailable' };
              if (files.length > 1 && reference === undefined)
                return {
                  kind: 'multiple_documents',
                  choices: files.map(({ name }, index) => ({ name, reference: String(index + 1) })),
                };
              const item = files[Number(reference ?? 1) - 1];
              if (!item) return { kind: 'document_unavailable' };
              return {
                kind: 'found',
                reference: reference ?? '1',
                async download() {
                  if (!guard.isCurrent()) return null;
                  documentSource = item.name;
                  const bytes =
                    scenario.media && settings.officeCreator
                      ? await readFile(
                          new URL('../../tests/fixtures/documents/lecture.docx', import.meta.url),
                        )
                      : Buffer.from(item.text);
                  return { name: item.name, bytes };
                },
              };
            },
          },
          async converter(file, request, controls) {
            conversions++;
            const result = await convert(file, request, controls);
            if ('edits' in request && result.kind === 'converted' && result.files.length)
              documentEdits = request.edits ?? [];
            return result;
          },
          client: {
            async complete(input) {
              firstRequest ??= input;
              request = input;
              return client.complete(input);
            },
          },
          model: settings.modelName ?? model,
          admission,
          inputLimit: modelContextTokens - preparation.config.maxOutputTokens,
          maxOutputTokens: preparation.config.maxOutputTokens,
          mediaHelp: scenario.media
            ? help
            : async () => 'Доступна правка и конвертация приложенного Word или TXT.',
          sessionId: () => 'synthetic-document-eval-' + scenario.id,
          disclosed: () => true,
        });
      const authority = codeAuthorization ?? {
        context: createContextAuthority(scenario.media ? 'vk:73' : 'synthetic:owner').create,
      };
      const image =
        images &&
        imagesEnabled &&
        imageAnswers({
          storage,
          adapter,
          context: authority.context,
          groupId: 314,
          authorized: async (current, actor) =>
            current.chatId === scope.chatId &&
            current.generation === scope.generation &&
            actor === stimulus.userId,
          model: settings.modelName ?? model,
          generation: images.generation,
          prepare: preparation.prepare,
          disclosed: () => true,
        });
      const create: OfficeCreator = async (format, content, controls) => {
        conversions++;
        if (settings.officeCreator) return settings.officeCreator(format, content, controls);
        return controls.start() === true
          ? {
              kind: 'converted',
              files: [{ name: createdFileTypes[format].name, bytes: Buffer.from(content) }],
              errors: {},
            }
          : { kind: 'cancelled' };
      };
      const rate = responseRateConfig();
      let settledJobId: number | undefined;
      const summaries =
        scenario.recap &&
        applicationSummaries({
          storage,
          model: 'synthetic-compression',
          sessionSecret: 'synthetic-recap',
          intervalMs: 300000,
          fragmentSize: 250,
          modelContext: 16000,
          inputBudget: 4000,
          signal: new AbortController().signal,
          platform: 'synthetic',
          group: () => true,
          disclosure: () => 1,
          backgroundReady: () => false,
          client: {
            async complete(input) {
              const data = JSON.parse(input.messages[0]!.text!) as {
                rows: [string, string, string][];
              };
              return {
                kind: 'complete',
                text: data.rows.map((row) => row[2]).join(' '),
                usage: { input: 1, output: 1 },
              };
            },
          },
        });
      const queue: ChatQueue = createAgentLoopQueue({
        storage,
        ...(addressPreferences ? { addressCurrent: addressPreferences.current } : {}),
        tracing: { messageRetentionDays: 30 },
        modelName: settings.modelName ?? model,
        loopOptions: { timeoutMs, maxAttemptsPerStep: 1 },
        config: { stopTimeoutMs: 1_000 },
        prepare: preparation.prepare,
        ...(web && { tokenBudget: true, llmAdmission: admission }),
        ...(image && { imageAnswer: image }),
        ...(documents && {
          tokenBudget: true,
          llmAdmission: admission,
          async documentAnswer(work, selected) {
            if (!selected) return null;
            const question = await storage.contextMessages.get(work.scope, work.messageId);
            return question ? documents(work, question, selected.order, selected.summary) : null;
          },
        }),
        ...(summaries && {
          tokenBudget: true,
          llmAdmission: admission,
          recapAnswer: async (work) => {
            const result = await summaries.answer(work);
            if (!result || 'outcome' in result) return result;
            return {
              ...result,
              finish(action, summary, model, current) {
                recapDecision = action.kind;
                if (action.kind === 'period') recapRange = action.period;
                return result.finish(action, summary, model, current);
              },
            };
          },
        }),
        ...(scenario.codeMode ||
        files ||
        scenario.topic ||
        scenario.historyTimezone ||
        scenario.passport?.tryGrant ||
        persona
          ? {
              tools: applicationTools(
                storage,
                adapter,
                authority,
                client,
                semantic?.search,
                scenario.codeMode ?? (files ? 'code' : 'standard'),
                files ? { reader: readDocument, create, disclosed: () => true } : undefined,
                web || searchSkill
                  ? {
                      create: (web ?? searchSkill)!.create,
                      disclosed: () => true,
                      client: settings.webImageClient ?? client,
                    }
                  : undefined,
                reminder?.port,
                imagesEnabled ? images?.generation : undefined,
              ),
              modelInputLimit: modelContextTokens - preparation.config.maxOutputTokens,
            }
          : {}),
        ...(gateSettings
          ? {
              autonomousReplies: true,
              tokenBudget: true,
              groupReplyGate: true,
              llmAdmission: admission,
              responseRate: rate,
            }
          : {}),
        client: {
          async complete(input) {
            if (playback?.state.opening)
              return { kind: 'complete', text: opening.answer, usage: { input: 0, output: 0 } };
            attempts++;
            if (input.tools) schemaBytes += Buffer.byteLength(JSON.stringify(input.tools));
            peak = Math.max(peak, estimateRequestInput(input) + input.maxOutputTokens);
            firstRequest ??= input;
            request = input;
            if (!gateSettings && !scenario.recap) return client.complete(input);
            mainStartMs ??= Math.round(performance.now() - admittedAt);
            return mainMeter.measure(() => client.complete(input));
          },
        },
        async onSettled(work, completion) {
          settledJobId = work.jobId;
          try {
            await publication.onSettled(work, completion);
          } finally {
            settlement.resolve(completion);
          }
        },
      });
      const gateStop = new AbortController();
      let gateWork: Promise<void> | undefined;
      try {
        stage = 'processing_failed';
        await queue.start();
        const gate =
          gateSettings &&
          createGroupReplyGate({
            storage,
            admission,
            current: queue.isRunning,
            policy: { limits: chatLimits(), responseRate: rate },
            platform: adapter.platform,
            scope: lifecycle.admissionScope,
            sessionId: () => 'synthetic-group-reply',
            signal: gateStop.signal,
            promote: queue.promoteGroupReply!,
            client: {
              async complete(input) {
                const result = await gateMeter.measure(
                  () =>
                    settings.groupReplyClient?.complete(input) ??
                    Promise.resolve({
                      kind: 'complete',
                      text: gateSettings.expected === 'answer' ? 'ответить' : 'промолчать',
                      usage: { input: 0, output: 0 },
                    }),
                );
                const decision = groupReplyDecision(result);
                gateChoice = decision === 'answer' || decision === 'silence' ? decision : 'failed';
                if (decision === 'failed')
                  gateFailure = result.kind === 'error' ? result.code : 'group_reply_failed';
                return result;
              },
            },
          });
        const router = createMessageRouter({
          storage,
          queue,
          ...(gate ? { groupReplyGate: gate.allowInitiative } : {}),
        });
        if (playback) {
          const initial = await router.receive(scope, playback.start(stimulus));
          if (
            initial.admission?.status !== 'queued' ||
            !(await waitForSettlement(settlement.promise, timeoutMs))
          )
            return evaluate('setup_failed');
          await playback.seed(storage, scope, stimulus.timestamp);
          settlement = Promise.withResolvers<QueueCompletion>();
        }
        admittedAt = performance.now();
        const routed = await router.receive(
          scope,
          stimulus,
          undefined,
          undefined,
          gate ? () => ({ ...disclosureStore(storage).gate(scope), respond: true }) : undefined,
        );
        if (playback) {
          if (routed.admission?.status === 'not_needed') {
            playback.state.admission = 'not_needed';
            return evaluate(null);
          }
          if (routed.admission?.status === 'queued') playback.state.admission = 'queued';
        }
        if (routed.admission?.status === 'not_needed' && gate) {
          if (routed.decision?.kind !== 'assessment') return evaluate(null);
          for (const message of gateSettings?.after ?? [])
            await storage.messages.append(scope, {
              ...message,
              timestamp: Date.now(),
            });
          gateWork = gate.run();
          const id = routed.admission.messageId;
          const deadline = performance.now() + timeoutMs;
          while (performance.now() < deadline) {
            const item = groupReplyGateStore(storage).valid(scope, id, Date.now());
            if (item?.state === 'queued') break;
            if (item?.state === 'finished') return evaluate(gateFailure);
            await delay(5);
          }
          if (gateFailure) return evaluate(gateFailure);
          if (groupReplyGateStore(storage).valid(scope, id, Date.now())?.state !== 'queued')
            return evaluate('settlement_timeout');
        } else if (routed.admission?.status !== 'queued') return evaluate('not_queued');
        const completion = await waitForSettlement(settlement.promise, timeoutMs);
        if (!completion) return evaluate('settlement_timeout');
        const jobId = routed.admission?.status === 'queued' ? routed.admission.jobId : settledJobId;
        if (jobId === undefined) return evaluate('trace_missing');
        trace = await storage.traces.get(scope, jobId);
        if (!trace) return evaluate('trace_missing');
        if (settings.observeDelivery) {
          const sent = answer as PublicationRequest | null;
          // Ответ о вышедшем может быть уже скрыт из контекста. Проверяем
          // саму квитанцию в изолированной БД и отдельно запрет повторного чтения.
          const recorded =
            (scenario.membership === 'multiple' || scenario.membership === 'one') && sent
              ? lifecycleBackend(storage).transaction(
                  scope,
                  (db) =>
                    !!db
                      .prepare(
                        `SELECT 1 FROM messages m WHERE m.chat_id=? AND m.platform_message_id='9' AND m.role='assistant'
              AND m.text=? AND m.reply_to_message_id=?
              AND (NOT EXISTS(SELECT 1 FROM tool_answer_subjects t WHERE t.answer_id=m.id)
                   OR NOT EXISTS(SELECT 1 FROM personal_visible_messages v WHERE v.id=m.id))`,
                      )
                      .get(scope.chatId, sent.text, sent.replyToMessageId ?? null),
                )
              : (await storage.messages.list(scope, { limit: 4 })).some(
                  (row) =>
                    row.role === 'assistant' &&
                    row.messageId === (sent?.kind === 'notice' ? '8' : '9') &&
                    row.text === sent?.text &&
                    row.replyToMessageId === sent.replyToMessageId &&
                    (sent.kind !== 'notice' || row.purpose === 'service_notice'),
                );
          settings.observeDelivery(trace.payload, recorded, answerCount);
        }
        if (playback) await playback.verify(storage, scope, answer);
        if (beforeGrant) {
          const after = await storage.authorization.transaction(scope, (tx) =>
            tx.bases(stimulus.userId),
          );
          grantsUnchanged =
            beforeGrant.length === after.length &&
            beforeGrant.every((basis) => after.includes(basis));
        }
        if (scenario.topic) topic = measureTopic(storage, scope, attempts, peak);
        const reason =
          reminder && completion.outcome === 'completed'
            ? null
            : classifyFailure(completion, trace);
        if (!reason && web) {
          stage = 'web_image_evaluation_failed';
          await web.assessReply(
            (answer as PublicationRequest | null)?.text ?? '',
            settings.webImageClient,
            AbortSignal.timeout(timeoutMs),
          );
        }
        if (!reason && scenario.media && settings.mediaEvaluator) {
          stage = 'media_evaluation_failed';
          mediaReplyMatches = await assessMediaReply(
            settings.mediaEvaluator,
            scenario.media,
            (answer as PublicationRequest | null)?.text ?? '',
            AbortSignal.timeout(timeoutMs),
          );
        }
        return evaluate(reason);
      } finally {
        gateStop.abort();
        await gateWork;
        await queue.stop();
      }
    } finally {
      codeAuthorization?.dispose();
      await storage.close();
    }
  } catch {
    return evaluate(stage);
  }
}

function defaultClient(scenario: Scenario): LlmClient {
  if (scenario.searchSkill) return searchSkillMock(scenario.searchSkill);
  if (scenario.webImage) return webImageMock(scenario.webImage);
  if (scenario.documents && (!scenario.media || scenario.media === 'convert'))
    return {
      async complete(input) {
        const usage = { input: 5, output: 3 };
        if (!input.tools?.length) return { kind: 'complete', usage, text: scenario.answer };
        const found = input.tools.some(({ name }) => name === 'document_operation');
        const args = !found
          ? { query: 'document_operation' }
          : scenario.media === 'convert'
            ? { operation: 'convert', formats: ['pdf'] }
            : scenario.id === 'document-selected-edit'
              ? { operation: 'edit', item: 1, formats: ['docx', 'pdf'] }
              : { operation: 'edit' };
        return {
          kind: 'tool_calls',
          usage,
          text: null,
          calls: [
            {
              id: found ? 'operate' : 'select',
              name: found ? 'document_operation' : 'find_tools',
              arguments: JSON.stringify(args),
            },
          ],
        };
      },
    };
  if (scenario.media)
    return {
      async complete(request) {
        if (
          scenario.media === 'natural-drawing' &&
          request.system.startsWith('Проверь только намерение')
        )
          return { kind: 'complete', text: 'DRAW', usage: { input: 5, output: 1 } };
        return mediaMock(scenario.media!);
      },
    };
  if (scenario.topic) return topicMock(scenario);
  if (scenario.recap)
    return {
      async complete() {
        if (scenario.recap === 'answer')
          return { kind: 'complete', text: scenario.answer, usage: { input: 1, output: 1 } };
        const period = scenario.recap === 'period';
        return {
          kind: 'tool_calls',
          text: null,
          calls: [
            {
              id: 'choice',
              name: period ? 'chat_recap' : 'clarify_recap',
              arguments: JSON.stringify(period ? { minutes: 120 } : { question: scenario.answer }),
            },
          ],
          usage: { input: 1, output: 1 },
        };
      },
    };
  if (scenario.semanticHistory) return semanticEvaluationClient;
  if (scenario.historySearch) return historySearchClient;
  if (scenario.historyTimezone) return yesterdayClient;
  if (scenario.passport?.tryGrant || scenario.persona?.profile)
    return deniedGrantClient(scenario.answer);
  return {
    async complete() {
      return {
        kind: 'complete',
        text: scenario.answer,
        usage: { input: null, output: null },
      };
    },
  };
}

export async function runLocalChatSummary(): Promise<EvaluationResult> {
  const result = await evaluateChatSummary(
    {
      async complete(request) {
        const data = JSON.parse(request.messages[0]!.text!) as
          { rows: [string, string, string][] } | { notes: string[] };
        const text = (
          'rows' in data ? data.rows.map(([, author, body]) => author + ' — ' + body) : data.notes
        ).join(' ');
        return { kind: 'complete', text, usage: { input: null, output: null } };
      },
    },
    AbortSignal.timeout(5000),
  );
  const outcome = result.passed ? 'passed' : 'failed';
  return {
    scenarioId: chatSummaryCase.id,
    scenarioRevision: chatSummaryCase.revision,
    model,
    prompt: {
      area: 'global',
      kind: 'system_prompt',
      key: 'chat-summary',
      version: summaryPromptRevision,
    },
    outcome,
    reason: null,
    criteria: summaryFactChecks(result.text).map(({ id, matches }) => ({
      id,
      outcome: matches ? 'passed' : 'failed',
      reason: matches ? 'matched' : 'mismatch',
    })),
  };
}

/** В каждом варианте тот же набор входов и те же прямые инструменты. */
export async function runDelegationComparison(
  run: (
    scene: (typeof import('./delegation').delegationCases)[number],
    mode: import('./delegation').DelegationMode,
  ) => Promise<import('./delegation').DelegationSample>,
  cases?: readonly string[],
) {
  const { delegationCases, delegationModes } = await import('./delegation');
  const rows: import('./delegation').DelegationSample[] = [];
  for (const scene of delegationCases) {
    if (cases && !cases.includes(scene.id)) continue;
    let direct: string | undefined;
    for (const mode of delegationModes) {
      const sample = await run(scene, mode);
      direct ??= JSON.stringify(sample.directTools);
      if (
        sample.id !== scene.id ||
        sample.mode !== mode ||
        JSON.stringify(sample.directTools) !== direct
      )
        throw Error('Несопоставимые варианты оценки.');
      rows.push(sample);
    }
  }
  return rows;
}
