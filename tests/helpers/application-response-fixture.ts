import { intentInstructions } from '../../src/core/questionnaire/intent';
import { existingWording } from './persona-replies';
import { trackUpdate } from './track-update';
import Database from 'better-sqlite3';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { runApplication } from '../../src/app/service';
import {
  leadingBotAddress,
  directlyAddressesName,
} from '../../src/core/message-router/name-address';
import { initializePrompt, resolveApplicationChat } from '../../src/app/setup';
import { createVkApi, createVkApiCall } from '../../src/channels/vk/api';
import type { VkApiCall } from '../../src/channels/vk/api';
import type { VkPollTransport } from '../../src/channels/vk/long-poll';
import { createVkRateLimiter } from '../../src/channels/vk/rate-limit';
import { loadApplicationConfig } from '../../src/config/application';
import type { LlmClient, LlmRequest, LlmResult } from '../../src/llm/types';
import type { TraceRecord } from '../../src/storage/trace-types';
import type { SafeLogger } from '../../src/logger/index';
import {
  choiceDisclosure,
  speechDisclosure,
  imageGenerationDisclosure,
  messageDocumentDisclosure,
  messagePhotoDisclosure,
  weatherDisclosure,
  webSearchDisclosure,
} from '../../src/core/chat-onboarding/introduction-text';
import { disclosureStore } from '../../src/storage/chat-disclosure-store';
import { openStorage } from '../../src/storage/index';
import { lifecycleBackend } from '../../src/storage/lifecycle-store';
import { noticeTemplate } from '../../src/storage/notice-types';
import { storageFixture } from './storage-fixture';
import type { ChatLimits } from '../../src/core/chat-limits/config';
import type { QuestionnaireInvitationSource } from '../../src/core/greetings/invitation';

export const group = 314;
// После прерванного теста следующая фикстура не должна сохранить предыдущий spy как часы.
const realMonotonic = performance.now.bind(performance);
export const peer = 2_000_000_041;
export const chat = `vk:${peer}` as const;
export const ownerId = 'vk:73';
export const mention = '[club314|Пенёк] Вопрос';
export const refusal = noticeTemplate('mention_flood');
export const answer = {
  kind: 'complete',
  text: 'Синтетический ответ',
  usage: { input: 1, output: 1 },
} as const;
const logger: SafeLogger = { event() {}, componentError() {}, debugError() {}, debugText() {} };

export function until(check: () => void | Promise<void>) {
  return vi.waitFor(check, { interval: 5, timeout: 1800 });
}

export async function fixture(
  options: {
    personaReplies?: import('../../src/contracts/persona-reply').PersonaReplies;
    personaClient?: LlmClient;
    restartPreparationMs?: number;
    maintainLease?: boolean;
    privateBridgeSocket?: string;
    codexSocket?: string;
    bindService?: (handle: import('../../src/contracts/bot-service').ServiceHandler) => () => void;
    startAt?: number | 'real';
    files?: ReturnType<typeof storageFixture>;
    resume?: boolean;
    limit?: number;
    choices?: boolean;
    profileNotice?: string;
    miniAppId?: string;
    retentionDays?: number;
    summaryIntervalMs?: number;
    summaryFragmentSize?: number;
    modelContextTokens?: number;
    toolMode?: 'standard' | 'code';
    model?: string;
    systemPrompt?: string;
    auxiliaryModel?: string;
    delegation?: import('../../src/app/auxiliary-input-meter').DelegationSettings;
    llmEnv?: Partial<Record<`LLM_${string}`, string>>;
    historyEncoder?: import('../../src/embeddings/e5').HistoryEncoder;
    modelClients?: {
      client?: LlmClient;
      auxiliaryClient?: LlmClient;
      delegationClient?: LlmClient;
      recapClient?: LlmClient;
    };
    taskChoiceClient?: LlmClient;
    groupReplyClient?: LlmClient;
    photoFetch?: typeof globalThis.fetch;
    documentFetch?: typeof globalThis.fetch;
    documentWorkspaceDir?: string;
    documentConverter?: import('../../src/documents/converter').DocumentConverter;
    uploadReplyPhoto?: NonNullable<import('../../src/channels/vk/api').VkApi['uploadReplyPhoto']>;
    uploadDocument?: NonNullable<import('../../src/channels/vk/api').VkApi['uploadDocument']>;
    generateImage?: import('../../src/contracts/image-generation').GenerateImage;
    presentationImages?: import('../../src/contracts/presentation-image').PresentationImageProviders;
    weather?: ReturnType<typeof import('../../src/weather/session').weatherService>;
    webSearch?: import('../../src/web-search/search').WebSearch;
    voice?: {
      client?: import('../../src/speech/openai').SpeechClient;
      transcribe?: import('../../src/contracts/voice-message').LocalRecognizer['transcribe'];
      fetch: typeof globalThis.fetch;
    };
    logger?: SafeLogger;
    upload?: (peer: number, data: Buffer) => Promise<string>;
    loseFileReceipt?: () => boolean;
    threshold?: number;
    window?: number;
    hold?: boolean;
    existingChat?: (path: string) => void;
    beforeVkRequest?: (
      method: Parameters<ReturnType<typeof createVkApi>['request']>[0],
      parameters: Parameters<ReturnType<typeof createVkApi>['request']>[1],
    ) => Promise<void>;
    userRequests?: number;
    active?: boolean;
    vkAdmins?: readonly number[];
    administrationIntervalMs?: number;
    stopTimeoutMs?: number;
    transport?: VkPollTransport;
    gatewaySocket?: string;
    greetings?: {
      readonly members?: readonly number[];
      readonly rules?: string;
      readonly questionnaire?: Pick<QuestionnaireInvitationSource, 'state'>;
    };
    quotas?: Partial<ChatLimits>;
  } = {},
) {
  const files = options.files ?? storageFixture();
  try {
    options.existingChat?.(files.path);
  } catch (error) {
    if (!options.files) files.cleanup();
    throw error;
  }
  const clock = vi.spyOn(Date, 'now');
  const monotonic = vi.spyOn(performance, 'now');
  let elapsed = 0;
  monotonic.mockImplementation(() => realMonotonic() + elapsed);
  const start =
    options.startAt === 'real' ? Date.now() : (options.startAt ?? Date.UTC(2026, 10, 23, 12));
  if (options.startAt !== 'real') clock.mockReturnValue(start);
  const { config } = loadApplicationConfig({
    env: {
      ...(options.gatewaySocket
        ? { VK_GATEWAY_SOCKET: options.gatewaySocket }
        : { VK_TOKEN: 'synthetic-vk' }),
      VK_GROUP_ID: String(group),
      BOT_OWNER_ID: ownerId,
      DATABASE_PATH: files.path,
      OPENCODE_API_KEY: 'synthetic-go',
      LLM_MODEL: options.model ?? 'synthetic-model',
      LLM_AUX_MODEL: options.auxiliaryModel,
      SUMMARY_INTERVAL_MS: String(options.summaryIntervalMs ?? 300000),
      SUMMARY_FRAGMENT_SIZE: String(options.summaryFragmentSize ?? 250),
      MODEL_CONTEXT_TOKENS: String(options.modelContextTokens ?? 16000),
      MESSAGE_RETENTION_DAYS: String(options.retentionDays ?? 30),
      LLM_SESSION_SECRET: 'synthetic-session',
      CHAT_RESPONSES_PER_MINUTE: String(options.limit ?? 6),
      CHAT_MENTION_FLOOD_THRESHOLD: String(options.threshold ?? 5),
      CHAT_MENTION_FLOOD_WINDOW_MS: String(options.window ?? 10000),
      ...(options.miniAppId && { VK_MINI_APP_ID: options.miniAppId }),
      ...(options.documentFetch && { VK_DOCUMENTS_ENABLED: '1' }),
      ...(options.documentWorkspaceDir && { DOCUMENT_WORKSPACE_DIR: options.documentWorkspaceDir }),
      ...options.llmEnv,
    },
    readFile: () => '',
  });
  const path = join(files.directory, 'prompt.txt');
  await writeFile(path, options.systemPrompt ?? 'Синтетическая инструкция.');
  expect(await initializePrompt(config, path)).toBeNull();

  const storage = await openStorage(files.path);
  const db = new Database(files.path);
  db.pragma('foreign_keys=ON');
  const disclosure = disclosureStore(storage);
  disclosure.register(
    {
      ...(options.profileNotice ? { profileNotice: options.profileNotice } : {}),
      provider: 'OpenCode Go',
      dataPolicy: 'history',
      storagePolicy: 'test',
      detailsText:
        'Тестовая формулировка\n\n' +
        [speechDisclosure, messagePhotoDisclosure].join('\n\n') +
        (options.choices ? '\n\n' + choiceDisclosure : '') +
        (options.documentFetch ? '\n\n' + messageDocumentDisclosure : '') +
        (options.generateImage ? '\n\n' + imageGenerationDisclosure : '') +
        (options.weather ? '\n\n' + weatherDisclosure : '') +
        (options.webSearch ? '\n\n' + webSearchDisclosure : ''),
      detailsUrl: 'https://example.test/info',
      ownerContact: 'Тест',
      change: 'material',
    },
    start,
  );
  let ready = Promise.withResolvers<void>();
  let listener: Parameters<VkPollTransport['run']>[0];
  const transport: VkPollTransport = {
    async run(callbacks, signal) {
      listener = callbacks;
      if (options.transport)
        return options.transport.run(
          {
            ...callbacks,
            async onUpdates(updates) {
              rememberPage(updates);
              return (await callbacks.onUpdates(updates)) !== false;
            },
            ...(callbacks.inspect && {
              async inspect(updates: readonly unknown[]) {
                rememberPage(updates);
                return callbacks.inspect!(updates);
              },
            }),
            onReady() {
              callbacks.onReady?.();
              ready.resolve();
            },
          },
          signal,
        );
      await callbacks.onGap('startup');
      callbacks.onReady?.();
      ready.resolve();
      if (!signal.aborted)
        await new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        });
    },
  };

  type Message = {
    peer_id: number;
    conversation_message_id: number;
    from_id: number;
    date: number;
    text: string;
    random_id?: number;
    reply_message?: Message;
    fwd_messages?: readonly unknown[];
    attachments?: readonly unknown[];
    action?: { type: string; member_id?: number };
  };
  const messages = new Map<string, Message>();
  const messageKey = (destination: number, cmid: number) => destination + '/' + cmid;
  function remember(message: Message) {
    messages.set(messageKey(message.peer_id, message.conversation_message_id), message);
  }
  const withdrawn = new Set<string>();
  function rememberPage(updates: readonly unknown[]) {
    for (const update of updates) {
      const event = update as { group_id?: number; type?: string; object?: { message?: Message } };
      const row = event.object?.message;
      if (event.group_id !== group || !row) continue;
      const key = messageKey(row.peer_id, row.conversation_message_id);
      if (event.type === 'message_delete') {
        withdrawn.add(key);
        messages.delete(key);
      } else if (!withdrawn.has(key) && (event.type === 'message_edit' || !messages.has(key))) {
        remember(row);
        serial = Math.max(serial, row.conversation_message_id);
      }
    }
  }
  const names = new Map<number, { first_name: string; last_name: string }>();
  const sends: (Message & { readonly disableMentions: number; readonly sendId: number })[] = [];
  let members: readonly number[] | null = options.greetings?.members ?? null;
  const filesSent: { peer: number; attachment: string }[] = [];
  let privateAllowed = true;
  const deniedGroups = new Set<number>();
  let serial = options.resume
    ? (db
        .prepare('SELECT coalesce(max(CAST(platform_message_id AS INTEGER)),0) FROM messages')
        .pluck()
        .get() as number)
    : 0;
  let tick = 0;
  let nextVoiceId = 1;
  let sendFault:
    ((text: string) => number | 'unknown' | 'unknownAfterDelivery' | undefined) | undefined;
  let receiptHold:
    | {
        readonly match: (text: string) => boolean;
        readonly enter: () => void;
        readonly wait: Promise<void>;
        readonly release: () => void;
      }
    | undefined;
  const holds: { release: () => void; finished: Promise<void> }[] = [];
  type VkRequestMatch = (
    method: Parameters<VkApiCall>[0],
    args: Parameters<VkApiCall>[1],
  ) => boolean;
  const requestHolds = new Set<{
    match: VkRequestMatch;
    wait: () => Promise<void>;
    release: () => void;
  }>();
  const limit = createVkRateLimiter({
    now: () => tick,
    wait: async (ms) => {
      tick += ms;
    },
  });
  const api = createVkApi(
    group,
    createVkApiCall(
      async (method, args) => {
        for (const hold of requestHolds) if (hold.match(method, args)) await hold.wait();
        if (method === 'users.get')
          return {
            response: String(args.user_ids)
              .split(',')
              .map((id) => ({ id: Number(id), first_name: 'Тест', ...names.get(Number(id)) })),
          };
        if (method === 'messages.getConversationsById')
          return {
            response: {
              items: [
                {
                  peer: { id: Number(args.peer_ids) },
                  can_write: { allowed: !deniedGroups.has(Number(args.peer_ids)) },
                  chat_settings: { state: 'in' },
                },
              ],
            },
          };
        if (method === 'messages.getConversationMembers') {
          const items = [
            { member_id: -group, is_admin: true },
            ...(members ?? []).map((member_id) => ({
              member_id,
              is_admin: options.vkAdmins?.includes(member_id) ?? false,
            })),
          ];
          return { response: { items, ...(members === null ? {} : { count: items.length }) } };
        }
        if (method === 'messages.getByConversationMessageId') {
          const items = String(args.conversation_message_ids)
            .split(',')
            .map((id) => messages.get(messageKey(Number(args.peer_id), Number(id))))
            .filter((item) => item !== undefined);
          const hold = receiptHold;
          if (
            hold &&
            !String(args.conversation_message_ids).includes(',') &&
            items.some((item) => item.from_id === -group && hold.match(item.text))
          ) {
            hold.enter();
            await hold.wait;
          }
          return { response: { items } };
        }
        if (method === 'docs.getMessagesUploadServer' && options.voice)
          return { response: { upload_url: 'https://voice.vk.ru/upload' } };
        if (method === 'docs.save' && options.voice)
          return {
            response: {
              type: 'audio_message',
              audio_message: {
                owner_id: -group,
                id: nextVoiceId++,
                duration: 1,
                link_ogg: 'https://voice.userapi.com/test.ogg',
              },
            },
          };
        if (method === 'messages.isMessagesFromGroupAllowed')
          return { response: { is_allowed: Number(privateAllowed) } };
        if (method === 'messages.send' && args.attachment && args.peer_ids === undefined) {
          filesSent.push({ peer: Number(args.peer_id), attachment: String(args.attachment) });
          if (options.loseFileReceipt?.())
            throw Error('Синтетическая потеря ответа после отправки файла');
          return { response: ++serial };
        }
        if (method === 'messages.setActivity' || method === 'messages.markAsRead')
          return { response: 1 };
        if (method !== 'messages.send') throw new Error('Неожиданный метод тестового VK');
        // VK возвращает прежнюю квитанцию при повторе того же random_id в окне дедупликации.
        const previous = sends.find(
          (row) =>
            row.peer_id === Number(args.peer_ids) &&
            row.sendId === Number(args.random_id) &&
            Date.now() - row.date * 1000 < 14_000,
        );
        if (previous) return { response: [previous] };
        const fault = sendFault?.(String(args.message));
        if (fault === 'unknown') throw Error('Синтетическая потеря квитанции');
        if (typeof fault === 'number') return { error: { error_code: fault } };
        const forward =
          args.forward === undefined
            ? undefined
            : (JSON.parse(String(args.forward)) as { conversation_message_ids: number[] });
        const parent =
          forward &&
          messages.get(messageKey(Number(args.peer_ids), forward.conversation_message_ids[0]!));
        const voiceReference =
          typeof args.attachment === 'string'
            ? /^audio_message(-?\d+)_(\d+)$/.exec(args.attachment)
            : undefined;
        const documentReferences =
          typeof args.attachment === 'string'
            ? args.attachment.split(',').flatMap((reference) => {
                const match = /^(doc|photo)(-?\d+)_(\d+)/.exec(reference);
                if (!match) return [];
                const [, type, owner, id] = match;
                return [{ type, [type!]: { owner_id: Number(owner), id: Number(id) } }];
              })
            : [];
        const row: Message = {
          peer_id: Number(args.peer_ids),
          conversation_message_id: ++serial,
          from_id: -group,
          date: Math.floor(Date.now() / 1000),
          text: String(args.message),
          ...(voiceReference && {
            attachments: [
              {
                type: 'audio_message',
                audio_message: {
                  owner_id: Number(voiceReference[1]),
                  id: Number(voiceReference[2]),
                  duration: 1,
                  link_ogg: 'https://voice.userapi.com/test.ogg',
                },
              },
            ],
          }),
          ...(documentReferences.length && { attachments: documentReferences }),
          ...(parent ? { reply_message: parent } : {}),
        };
        remember({ ...row, random_id: Number(args.random_id) });
        sends.push({
          ...row,
          disableMentions: Number(args.disable_mentions),
          sendId: Number(args.random_id),
        });
        if (fault === 'unknownAfterDelivery')
          throw Error('Синтетическая потеря квитанции после отправки');
        return { response: [row] };
      },
      async (call, guard) => {
        if (!options.hold || !guard?.beforeSend) return limit(call, guard);
        const pause = Promise.withResolvers<void>();
        const finished = Promise.withResolvers<void>();
        holds.push({ release: pause.resolve, finished: finished.promise });
        await pause.promise;
        try {
          return await limit(call, guard);
        } finally {
          finished.resolve();
        }
      },
    ),
  );
  let stop = new AbortController();
  const complete = vi.fn<(request: LlmRequest) => Promise<LlmResult>>(async () => answer);
  const questionnaireIntent = vi.fn<LlmClient['complete']>(async () => ({
    ...answer,
    text: '{"intent":"answers"}',
  }));
  const modelComplete: LlmClient['complete'] = (request) =>
    request.system === intentInstructions ? questionnaireIntent(request) : complete(request);
  const assess = vi.fn<LlmClient['complete']>(async (request) => {
    const data = JSON.parse(request.messages[0]!.text!);
    const text = data.исходная.текст as string;
    const addressed = directlyAddressesName(text) || (!data.пересылка && leadingBotAddress(text));
    return {
      kind: 'complete',
      text: addressed ? 'ответить' : 'промолчать',
      usage: { input: 0, output: 0 },
    };
  });
  const appLogger = options.logger ?? logger;
  const launch = () =>
    runApplication(
      config,
      options.gatewaySocket
        ? {
            ...appLogger,
            event(event, level) {
              if (event.event === 'vk_connection' && event.reason === 'previous_position')
                ready.resolve();
              appLogger.event(event, level);
            },
          }
        : appLogger,
      stop.signal,
      {
        ...(options.restartPreparationMs && { restartPreparationMs: options.restartPreparationMs }),
        ...(options.bindService && { bindService: options.bindService }),
        ...(options.privateBridgeSocket && { privateBridgeSocket: options.privateBridgeSocket }),
        ...(options.codexSocket && { codexSocket: options.codexSocket }),
        vk: {
          api: {
            ...api,
            ...(options.beforeVkRequest
              ? {
                  async request(...args: Parameters<typeof api.request>) {
                    await options.beforeVkRequest!(args[0], args[1]);
                    return api.request(...args);
                  },
                }
              : {}),
            ...(options.upload ? { uploadPrivateDocument: options.upload } : {}),
            ...(options.uploadReplyPhoto && { uploadReplyPhoto: options.uploadReplyPhoto }),
            ...(options.uploadDocument && { uploadDocument: options.uploadDocument }),
          },
          transport,
          ...(options.documentFetch && { documentFetch: options.documentFetch }),
          ...(options.photoFetch && { photoFetch: options.photoFetch }),
          ...(options.voice && { voiceFetch: options.voice.fetch }),
        },
        ...(options.generateImage && { generateImage: options.generateImage }),
        ...(options.presentationImages && { presentationImages: options.presentationImages }),
        ...(options.weather && { weather: options.weather }),
        ...(options.webSearch && { webSearch: options.webSearch }),
        ...(options.documentConverter && { documentConverter: options.documentConverter }),
        ...(options.historyEncoder && { historyEncoder: options.historyEncoder }),
        ...(options.voice?.client && { speech: options.voice.client }),
        ...(options.voice?.transcribe && { recognizer: { transcribe: options.voice.transcribe } }),
        ...(options.delegation && { delegation: options.delegation }),
        ...(options.toolMode && { toolMode: options.toolMode }),
        ...(options.personaClient
          ? { personaClient: options.personaClient }
          : { personaReplies: options.personaReplies ?? existingWording }),
        ...(options.modelClients ?? {
          client: { complete: modelComplete },
          auxiliaryClient: { complete: modelComplete },
        }),
        taskChoiceClient: options.taskChoiceClient ?? {
          complete: async () => ({ ...answer, text: JSON.stringify({ mode: 'direct' }) }),
        },
        groupReplyClient: options.groupReplyClient ?? { complete: assess },
        onboardingIntervalMs: 5,
        ...(options.stopTimeoutMs === undefined ? {} : { stopTimeoutMs: options.stopTimeoutMs }),
        ...(options.administrationIntervalMs === undefined
          ? {}
          : {
              administrationIntervalMs: options.administrationIntervalMs,
            }),
        ...(options.greetings
          ? {
              greetingIntervalMs: 5,
              membershipScanMs: 10,
              membershipStaggerMs: 0,
              ...(options.greetings.rules ? { greetingRules: () => options.greetings!.rules } : {}),
              ...(options.greetings.questionnaire
                ? { questionnaireInvitations: options.greetings.questionnaire }
                : {}),
            }
          : {}),
        chatLimits: {
          userRequests: options.userRequests ?? 100,
          chatRequests: 100,
          ...options.quotas,
        },
      },
    );
  let running = launch();
  async function close(expected: Awaited<ReturnType<typeof runApplication>> = null) {
    stop.abort();
    receiptHold?.release();
    for (const hold of holds) hold.release();
    for (const hold of requestHolds) hold.release();
    try {
      expect(await running).toBe(expected);
    } finally {
      db.close();
      await storage.close();
      if (!options.files) files.cleanup();
      clock.mockRestore();
      monotonic.mockRestore();
    }
  }
  try {
    await ready.promise;
    await resolveApplicationChat(
      { databasePath: files.path, ownerId },
      chat,
      options.resume || options.existingChat ? 'continue' : 'new',
    );
    const scope = lifecycleBackend(storage).current(chat);
    await until(() => expect(disclosure.gate(scope).version).toBe(disclosure.latest()?.version));
    if (options.active) await storage.chats.update(scope, { responseMode: 'active' });
    sends.length = 0;
    return {
      at(ms: number) {
        if (options.active || options.greetings || options.maintainLease) {
          // Промежуточные продления аренды при скачке управляемых часов.
          db.prepare(
            'UPDATE queue_lease SET expires_at=max(expires_at,?) WHERE token IS NOT NULL',
          ).run(start + ms + 30_000);
        }
        clock.mockReturnValue(start + ms);
        elapsed = ms;
      },
      sends,
      setPrivateAllowed(value: boolean) {
        privateAllowed = value;
      },
      setGroupAllowed(destination: number, allowed: boolean) {
        if (allowed) deniedGroups.delete(destination);
        else deniedGroups.add(destination);
      },
      emptyPoll() {
        return listener.onUpdates([]);
      },
      transportRetry() {
        return listener.onGap('transport_error');
      },
      setMembers(value: readonly number[] | null) {
        members = value;
      },
      loseObservation() {
        return listener.onGap('lost_position');
      },
      membership(type: string, actor: number, member?: number, destination = peer) {
        const row: Message = {
          peer_id: destination,
          conversation_message_id: ++serial,
          from_id: actor,
          date: Math.floor(Date.now() / 1000),
          text: '',
          action: { type, ...(member === undefined ? {} : { member_id: member }) },
        };
        remember(row);
        trackUpdate(
          listener.onUpdates([{ type: 'message_new', group_id: group, object: { message: row } }]),
        );
        return row.conversation_message_id;
      },
      stop() {
        stop.abort();
        return running;
      },
      async restart(
        resume = false,
        neighbors: readonly number[] = [],
        options: { retainReceipt?: boolean } = {},
      ) {
        stop.abort();
        if (!options.retainReceipt) receiptHold?.release();
        for (const hold of holds) hold.release();
        expect(await running).toBeNull();
        ready = Promise.withResolvers<void>();
        stop = new AbortController();
        running = launch();
        await ready.promise;
        if (resume)
          for (const destination of [peer, ...neighbors])
            await resolveApplicationChat(
              { databasePath: files.path, ownerId },
              `vk:${destination}`,
              'continue',
            );
      },
      async connectGroup(destination: number) {
        const id = `vk:${destination}` as const;
        await resolveApplicationChat({ databasePath: files.path, ownerId }, id, 'new');
        const connected = lifecycleBackend(storage).current(id);
        await until(() =>
          expect(disclosure.gate(connected).version).toBe(disclosure.latest()?.version),
        );
        return connected;
      },
      filesSent,
      holds,
      complete,
      questionnaireIntent,
      assess,
      db,
      storage,
      scope,
      start,
      holdReceipt(match: (text: string) => boolean) {
        const entered = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        const release = () => {
          receiptHold = undefined;
          gate.resolve();
        };
        receiptHold = { match, enter: entered.resolve, wait: gate.promise, release };
        return { entered: entered.promise, release };
      },
      holdRequest(match: VkRequestMatch) {
        const entered = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        const hold = {
          match,
          wait() {
            entered.resolve();
            return gate.promise;
          },
          release() {
            requestHolds.delete(hold);
            gate.resolve();
          },
        };
        requestHolds.add(hold);
        return { entered: entered.promise, release: hold.release };
      },
      failSend(fault: typeof sendFault) {
        sendFault = fault;
      },
      async trace(id: number, timeout = 1800, destination = peer): Promise<TraceRecord> {
        const target =
          destination === peer ? scope : lifecycleBackend(storage).current(`vk:${destination}`);
        let result: Awaited<ReturnType<typeof storage.traces.get>> = null;
        await vi.waitFor(
          async () => {
            const job = db
              .prepare(
                `SELECT j.id FROM queue_jobs j JOIN messages m ON j.message_id=m.id
            WHERE j.chat_id=? AND m.platform_message_id=?`,
              )
              .get(target.chatId, String(id)) as { id: number } | undefined;
            expect(job).toBeDefined();
            result = await storage.traces.get(target, job!.id);
            expect(result?.finishedAt).not.toBeNull();
            expect(result?.payload.publication.status).toBeDefined();
            expect(result?.payload.publication.status).not.toBe('pending_checks');
            expect(result?.payload.publication.status).not.toBe('allowed');
          },
          { timeout, interval: 5 },
        );
        return result!;
      },
      close,
      name(from: number, first: string, last = '') {
        names.set(from, { first_name: first, last_name: last });
      },
      hideVkMessage(id: number, destination = peer) {
        messages.delete(messageKey(destination, id));
      },
      message(id: number, destination = peer) {
        return messages.get(messageKey(destination, id))!;
      },
      async updateVoice(id: number, attachments: readonly unknown[], destination = peer) {
        const prior = messages.get(messageKey(destination, id))!;
        const message = { ...prior, attachments };
        remember(message);
        return listener.onUpdates([{ type: 'message_edit', group_id: group, object: { message } }]);
      },
      replay(id: number, destination?: number) {
        const message =
          destination === undefined
            ? [...messages.values()].find((row) => row.conversation_message_id === id)
            : messages.get(messageKey(destination, id));
        if (message)
          trackUpdate(
            listener.onUpdates([{ type: 'message_new', group_id: group, object: { message } }]),
          );
      },
      submit(
        text: string,
        from = 41,
        parent?: Message,
        destination = peer,
        forwarded: boolean | string | readonly unknown[] = false,
        cmid = serial + 1,
        attachments?: readonly unknown[],
      ) {
        serial = Math.max(serial, cmid);
        const row: Message = {
          peer_id: destination,
          conversation_message_id: cmid,
          from_id: from,
          date: Math.floor(Date.now() / 1000),
          text,
          ...(parent ? { reply_message: parent } : {}),
          ...(attachments ? { attachments } : {}),
          ...(forwarded === false
            ? {}
            : {
                fwd_messages: Array.isArray(forwarded)
                  ? forwarded
                  : [typeof forwarded === 'string' ? { from_id: 88, text: forwarded } : {}],
              }),
        };
        remember(row);
        trackUpdate(
          listener.onUpdates([{ type: 'message_new', group_id: group, object: { message: row } }]),
        );
        return row.conversation_message_id;
      },
      journaled(id: number) {
        return until(async () =>
          expect(
            (await storage.messages.list(scope, { limit: 100 })).some(
              (row) => row.messageId === String(id),
            ),
          ).toBe(true),
        );
      },
      published(id: number) {
        return until(() =>
          expect(sends.some((item) => item.reply_message?.conversation_message_id === id)).toBe(
            true,
          ),
        );
      },
      suppressed(id: number) {
        return until(async () => {
          const trace = await storage.traces.last(scope);
          expect(trace?.payload.publication).toMatchObject({
            status: 'suppressed',
            reason: 'response_rate',
          });
          expect((await storage.messages.get(scope, trace!.messageId))?.messageId).toBe(String(id));
        });
      },
      interrupted(id: number) {
        return until(() => {
          const row = db
            .prepare(
              `SELECT j.outcome FROM queue_jobs j JOIN messages m ON j.message_id=m.id
            WHERE j.chat_id=? AND m.platform_message_id=?`,
            )
            .get(chat, String(id));
          expect(row).toEqual({ outcome: 'interrupted' });
        });
      },
      requests() {
        return db
          .prepare('SELECT count(*) FROM request_quota_admissions WHERE chat_id=?')
          .pluck()
          .get(chat);
      },
      slots() {
        return db
          .prepare('SELECT count(*) AS n FROM response_rate_publications WHERE chat_id=?')
          .pluck()
          .get(chat);
      },
      notices() {
        return db
          .prepare('SELECT count(*) AS n FROM notice_periods WHERE chat_id=?')
          .pluck()
          .get(chat);
      },
      seedSlots(n: number) {
        for (let i = 0; i < n; i++)
          db.prepare("INSERT INTO response_rate_publications VALUES(?,?,?,?,'delivered')").run(
            chat,
            scope.generation,
            `fixture:${i}`,
            start - 59000,
          );
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export const standardFixture = (options: Parameters<typeof fixture>[0] = {}) =>
  fixture({ ...options, toolMode: 'standard' });
