import {
  unverifiedOriginal,
  directReference,
  type ConversationResult,
} from '../context/private-conversation';
import { choiceInput } from './followup';
import { createRouterMetrics } from './metrics';
import type { SafeLogger } from '../../logger/types';
import type {
  ChatId,
  ConnectionScope,
  IncomingMessage,
  AuthorizationContext,
  UserId,
} from '../../contracts/index';
import type { Storage } from '../../storage/index';
import type { ChatQueue, ReceivedInput } from '../chat-queue/types';
import type { RoutingDecision, ServiceCommand } from './types';
import { ordinaryGroupRoute, routeMessage } from './routing';
import { addressesQuestionnaireByName, glossaryBotNames } from './name-address';
import { chatPassportStore } from '../../storage/chat-passport-store';
import { validIncoming } from './validation';
import { ambiguousForgetSource, topicForgetIntent } from '../context/topic-forget-intent';
import { commandAccess, type RouterAuthorization } from './command-boundary';
import type { InvitationReplyStatus } from '../../storage/questionnaire-invitation-input';
import { isQuestionnaireInvitationWarning } from '../questionnaire/text';
import type {
  FloodNotice,
  RoutedQueueDecision,
  RouteMetadata,
  RoutedAdmissionGuard,
} from '../../storage/queue-types';
function fromDecision(value: RoutedQueueDecision): RoutingDecision {
  if (value.route) return { kind: 'ordinary', reason: value.route.kind, route: value.route };
  if (value.reason === 'service') return { kind: 'service', reason: 'service' };
  if (value.reason === 'assessment' && value.assessment)
    return { kind: 'assessment', reason: 'assessment', assessment: value.assessment };
  return {
    kind: 'silence',
    reason: value.reason as Extract<RoutingDecision, { kind: 'silence' }>['reason'],
    ...(value.initiative ? { initiative: value.initiative } : {}),
  };
}
export interface RouterOptions {
  readonly mute?: ReturnType<typeof import('../moderation/mute').muteHandler>;
  readonly trackModeration?: (work: Promise<void>) => void;
  readonly transcription?: ReturnType<
    typeof import('../chat-queue/transcription').createTranscription
  >;
  readonly logger?: SafeLogger;
  readonly storage: Storage;
  readonly queue: ChatQueue;
  readonly chatActions?: import('./choice-actions').ReplyActions;
  readonly ownTaskReply?: (
    scope: ConnectionScope,
    message: IncomingMessage,
    now: number,
  ) => boolean;
  readonly groupReplyGate?: (scope: ConnectionScope, id: number, now: number) => boolean;
  readonly authorization?: RouterAuthorization;
  readonly canAnswerQuestionnaire?: (
    scope: ConnectionScope,
    user: UserId,
    messageId: number,
    receivedAt: number,
  ) => boolean;
  readonly invitationReply?: (
    scope: ConnectionScope,
    user: UserId,
    receipt: string,
    messageId: number,
    receivedAt: number,
  ) => InvitationReplyStatus | undefined;
  readonly onInvitationHint?: (
    scope: ConnectionScope,
    status: 'restart' | 'warning' | 'pending' | 'guidance',
    user: UserId,
    isCurrent: () => boolean,
  ) => void;
  readonly onConversation?: (
    scope: ConnectionScope,
    message: IncomingMessage,
    result: ConversationResult,
    current: () => boolean,
  ) => void;
  readonly commandInput?: (message: IncomingMessage) => IncomingMessage;
  readonly recognizeCommand?: (
    message: IncomingMessage,
    replyToOther: boolean | undefined,
    scope: ConnectionScope,
  ) => ServiceCommand | null;
  readonly identity?: (
    scope: ConnectionScope,
    message: IncomingMessage,
  ) => AuthorizationContext | undefined;
  readonly executeCommand?: (
    context: AuthorizationContext,
    message: IncomingMessage,
    isCurrent: () => boolean,
    replayOnly?: boolean,
    command?: ServiceCommand,
    isObserving?: () => boolean,
  ) => Promise<void>;
  readonly onSilentRequest?: (scope: ConnectionScope, id: number, current: () => boolean) => void;
  readonly onAccepted?: (scope: ConnectionScope, messageId: number) => void;
  readonly onDecision?: (decision: RoutingDecision) => void;
  readonly onFlood?: (
    scope: ConnectionScope,
    candidate: FloodNotice,
    isCurrent: () => boolean,
  ) => void;
  readonly onQueueFull?: (
    scope: ConnectionScope,
    messageId: number,
    route: RouteMetadata,
    guard: { readonly signal: AbortSignal; readonly isCurrent: () => boolean },
  ) => Promise<void> | void;
}
export function createMessageRouter(options: RouterOptions) {
  const metrics = createRouterMetrics(options.logger);
  const passport = options.groupReplyGate ? chatPassportStore(options.storage) : undefined;
  return Object.freeze({
    stats: metrics.snapshot,
    registerInput(chatId: ChatId, scope: ConnectionScope | undefined, current: () => boolean) {
      return options.queue.registerInput(chatId, scope, current);
    },
    async receive(
      scope: ConnectionScope,
      input: IncomingMessage,
      context?: AuthorizationContext,
      isCurrent?: () => boolean,
      admissionGuard?: RoutedAdmissionGuard,
      replyToOther?: boolean,
      isObserving?: () => boolean,
      received?: ReceivedInput,
    ) {
      const message = Object.freeze({ ...input });
      if (isCurrent && !isCurrent()) return { decision: null, admission: null };
      if (!validIncoming(message) || message.chatId !== scope.chatId)
        return {
          decision: { kind: 'silence', reason: 'invalid_input' } as RoutingDecision,
          admission: null,
        };
      if (admissionGuard && !admissionGuard().journal) return { decision: null, admission: null };
      const settings = (
        await options.storage.chats.create(scope, {
          responseMode: 'normal',
          enabled: true,
          createdAt: message.timestamp,
        })
      ).settings;
      if (isCurrent && !isCurrent()) return { decision: null, admission: null };
      const commandMessage = options.commandInput?.(message) ?? message;
      const command = options.recognizeCommand?.(commandMessage, replyToOther, scope) ?? null;
      if (command) context ??= options.identity?.(scope, message);
      const service = command
        ? await commandAccess(options.authorization, context, scope, message, command)
        : undefined;
      if (isCurrent && !isCurrent()) return { decision: null, admission: null };
      if (!settings.enabled) {
        const decision = routeMessage({ message, settings, ...(service ? { service } : {}) });
        return { decision, admission: null };
      }
      const reserve = options.mute?.(scope, message);
      if (reserve) {
        let enforce: (() => Promise<void>) | undefined;
        const { admission } = await options.queue.admitRouted(
          scope,
          {
            chatId: message.chatId,
            messageId: message.messageId,
            userId: message.userId,
            authorName: 'Участник',
            isGroupChat: true,
            senderBot: false,
            role: 'user',
            text: 'Сообщение под мутом',
            timestamp: message.timestamp,
          },
          () => {
            enforce = reserve();
            return { reason: 'service', route: null, skipQuestionnaire: true };
          },
          admissionGuard,
          true,
          received,
        );
        if (admission.status === 'not_needed') {
          if (enforce) {
            if (options.trackModeration) options.trackModeration(enforce());
            else await enforce();
          }
          if (context && command?.action === 'profile.self.manage' && service?.allowed)
            await options.executeCommand?.(
              context,
              commandMessage,
              () => {
                const gate = admissionGuard?.();
                return (!isCurrent || isCurrent()) && (!gate || gate.journal);
              },
              undefined,
              command,
              isObserving,
            );
        }
        return { decision: null, admission };
      }
      const recording = message.attachments.find(
        ({ voiceTranscript }) => voiceTranscript !== undefined,
      );
      const documents = message.attachments.filter(({ kind }) => kind === 'doc');
      const record = {
        chatId: message.chatId,
        messageId: message.messageId,
        userId: message.userId,
        authorName: message.authorName,
        isGroupChat: message.isGroupChat,
        senderBot: message.isBot,
        role: 'user' as const,
        attachmentCount: message.attachments.length,
        ...(message.isGroupChat &&
          message.hasForwarded &&
          message.forwardedSources && { forwardedSources: message.forwardedSources }),
        ...(message.isGroupChat &&
          !command &&
          message.attachments.length > 0 && {
            attachmentMetadata: message.attachments.flatMap(({ kind, reference, name }, index) =>
              kind === 'photo' || kind === 'doc' || kind === 'video'
                ? ([
                    {
                      kind,
                      position: index + 1,
                      ...(reference && { reference }),
                      ...(name && { name }),
                    },
                  ] as const)
                : [],
            ),
          }),
        ...(message.attachments.length > 0 && {
          photoReferences: message.attachments
            .filter(({ kind }) => kind === 'photo')
            .map(({ reference }) => reference ?? null),
        }),
        ...(message.replyHasPhoto && { replyHasPhoto: message.replyHasPhoto }),
        ...(documents.length && {
          documentReferences: documents.map(({ reference }) => reference ?? null),
        }),
        ...(message.replyHasDocument && { replyHasDocument: true as const }),
        ...(recording &&
          !options.transcription && {
            voiceRecording: {
              ...(recording.reference === undefined ? {} : { reference: recording.reference }),
              transcript: recording.voiceTranscript ?? { state: 'absent' as const },
            },
          }),
        text:
          command?.action === 'speech.say' ||
          (!message.isGroupChat &&
            !command &&
            topicForgetIntent(commandMessage.text).kind === 'request')
            ? commandMessage.text
            : (command?.journalLabel ?? message.text),
        timestamp: message.timestamp,
        ...(message.replyToMessageId ? { replyToMessageId: message.replyToMessageId } : {}),
      };
      const admit = async (message: IncomingMessage, voiceId?: number, assigned = scope) => {
        let choice = false;
        const result = await options.queue.admitRouted(
          assigned,
          record,
          (snapshot) => {
            const answerForm =
              message.isBot === false &&
              !message.text.trimStart().startsWith('/') &&
              !message.hasForwarded &&
              message.replyAddress !== 'unknown' &&
              (message.isGroupChat || message.chatId === message.userId);
            const receipt =
              !command && !recording && message.isGroupChat && message.replyAddress === 'bot'
                ? message.replyToMessageId
                : undefined;
            if (
              receipt &&
              answerForm &&
              !message.attachments.length &&
              !message.hasOtherAddress &&
              options.chatActions?.recognizes(scope, message)
            ) {
              choice = true;
              return { reason: 'service', route: null, skipQuestionnaire: true };
            }
            const invitation =
              receipt &&
              (options.invitationReply?.(
                scope,
                message.userId,
                receipt,
                snapshot.message.id,
                snapshot.receivedAt,
              ) ??
                (isQuestionnaireInvitationWarning(message.botReplyText) ? 'ignore' : undefined));
            const glossary =
              !service && message.isGroupChat && snapshot.settings.responseMode !== 'silent'
                ? passport?.read(scope).find(({ section }) => section === 'glossary')
                : undefined;
            const decision = routeMessage({
              message,
              settings: snapshot.settings,
              ownTaskReply:
                !service &&
                answerForm &&
                message.isGroupChat &&
                message.replyAddress === 'other' &&
                message.replyAuthorId === message.userId &&
                !!message.replyToMessageId &&
                !message.hasOtherAddress &&
                !message.attachments.length &&
                !!message.text.trim() &&
                !message.text.trimStart().startsWith('/') &&
                options.ownTaskReply?.(assigned, message, snapshot.receivedAt) === true,
              considerInitiative: options.queue.autonomousReplies === true,
              ...(passport && {
                replyGate: {
                  allowInitiative:
                    !service &&
                    message.isGroupChat &&
                    message.isBot === false &&
                    !message.isMentioned &&
                    !message.isReplyToBot &&
                    !message.replyToMessageId &&
                    !message.hasOtherAddress &&
                    snapshot.settings.responseMode === 'active' &&
                    options.groupReplyGate?.(scope, snapshot.message.id, snapshot.receivedAt) ===
                      true,
                  ...(glossary ? { glossary: glossaryBotNames(glossary) } : {}),
                },
              }),
              questionnaireName:
                !service &&
                answerForm &&
                message.isGroupChat &&
                addressesQuestionnaireByName(message.text) &&
                options.canAnswerQuestionnaire?.(
                  scope,
                  message.userId,
                  snapshot.message.id,
                  snapshot.receivedAt,
                ) === true,
              ...(service ? { service } : {}),
            });
            if (receipt && invitation && decision.kind === 'ordinary') {
              const status =
                answerForm && !message.hasOtherAddress && !message.attachments.length
                  ? invitation
                  : 'ignore';
              return {
                questionnaireInvitation: { receipt, status },
                reason: status === 'answer' ? decision.reason : 'service',
                route: status === 'answer' ? decision.route : null,
              };
            }
            const personal =
              !message.isGroupChat && message.chatId === message.userId && message.isBot === false;
            const ordinary = personal && !service && decision.kind === 'ordinary';
            const readReference = ordinary && !recording && directReference(message);
            return {
              reason: decision.reason,
              ...(personal &&
                decision.kind === 'service' &&
                command?.action === 'context.self.manage' &&
                command.conversation && { conversation: command.conversation }),
              ...(ordinary &&
                (message.replyToMessageId ||
                  message.unverifiedReplyToMessageId ||
                  message.replyAddress ||
                  readReference) && {
                  privateSource: {
                    ...(message.isReplyToBot &&
                      message.replyAddress === 'bot' && { replyToBot: true as const }),
                    ...(message.replyAuthorId && { replyAuthor: message.replyAuthorId }),
                    ...(message.assistantSelected && { assistantSelected: true as const }),
                    ...((message.hasForwarded ||
                      message.hasOtherAddress ||
                      message.replyAddress === 'unknown' ||
                      message.unverifiedReplyToMessageId ||
                      (!message.replyToMessageId && message.replyAddress)) && {
                      unavailable: true as const,
                    }),
                    ...(readReference && { readReference: true as const }),
                  },
                }),
              ...(options.groupReplyGate &&
                !service &&
                choiceInput(message) &&
                (decision.reason === 'not_addressed' ||
                  (decision.kind === 'assessment' &&
                    decision.assessment.kind === 'initiative' &&
                    !decision.assessment.matchedName)) && { checkChoice: true as const }),
              ...(!message.isGroupChat &&
                ambiguousForgetSource(message) && { blockTopicEdit: true as const }),
              ...(decision.kind === 'assessment' &&
                snapshot.settings.responseMode !== 'silent' && {
                  assessment: {
                    ...decision.assessment,
                    mode: snapshot.settings.responseMode,
                    ...(message.replyAuthorId ? { replyAuthorId: message.replyAuthorId } : {}),
                    otherAddress: message.hasOtherAddress === true,
                    forwarded: message.hasForwarded === true,
                  },
                }),
              ...(!command &&
              !recording &&
              message.isBot === false &&
              !message.hasForwarded &&
              !message.text.trimStart().startsWith('/') &&
              (message.isGroupChat || message.chatId === message.userId)
                ? { profileUpdate: true as const }
                : {}),
              ...(!answerForm ||
              recording ||
              command?.saveProfile ||
              command?.action === 'speech.say'
                ? { skipQuestionnaire: true as const }
                : {}),
              ...(decision.kind === 'service' &&
              command &&
              ['reminder.manage', 'profile.self.address'].includes(command.action)
                ? { privateCommand: true as const }
                : {}),
              route: decision.kind === 'ordinary' ? decision.route : null,
              ...(decision.kind === 'silence' && decision.initiative
                ? { initiative: decision.initiative }
                : {}),
            };
          },
          admissionGuard,
          command?.journalLabel === undefined ? undefined : true,
          voiceId === undefined ? received : undefined,
          voiceId,
        );
        const decision = result.decision ? fromDecision(result.decision) : null;
        if (decision) {
          metrics?.record(decision);
          try {
            options.onDecision?.(decision);
          } catch {
            /* Диагностика не меняет решение. */
          }
        }
        if (result.admission.status === 'queued' && decision?.kind === 'ordinary') {
          try {
            options.onAccepted?.(assigned, result.admission.messageId);
          } catch {
            /* Не блокируем ответ. */
          }
        }
        if (result.floodNotice) {
          const candidate = result.floodNotice;
          options.onFlood?.(scope, candidate, () => {
            if (!options.queue.isRunning() || (isCurrent && !isCurrent())) return false;
            const gate = admissionGuard?.();
            return !gate || (gate.journal && gate.ordinary !== false);
          });
        }
        if (result.admission.status === 'queue_full' && decision?.kind === 'ordinary')
          await options.onQueueFull?.(scope, result.admission.messageId, decision.route, {
            signal: options.queue.signal,
            isCurrent: () => {
              if (!options.queue.isRunning() || (isCurrent && !isCurrent())) return false;
              const gate = admissionGuard?.();
              return !gate || (gate.journal && gate.ordinary !== false);
            },
          });
        if (
          choice &&
          result.admission.status === 'not_needed' &&
          options.queue.isRunning() &&
          (!isCurrent || isCurrent())
        ) {
          const gate = admissionGuard?.();
          if (!gate || (gate.journal && gate.ordinary !== false))
            await options.chatActions?.reply(scope, message, result.admission.messageId);
        }
        const invitationStatus = result.decision?.questionnaireInvitation?.status;
        if (
          result.admission.status === 'not_needed' &&
          (invitationStatus === 'guidance' ||
            invitationStatus === 'restart' ||
            invitationStatus === 'warning' ||
            invitationStatus === 'pending')
        )
          options.onInvitationHint?.(scope, invitationStatus, message.userId, () => {
            if (!options.queue.isRunning() || (isCurrent && !isCurrent())) return false;
            const gate = admissionGuard?.();
            return !gate || (gate.journal && gate.ordinary !== false);
          });
        if (result.conversationResult && result.admission.status === 'not_needed') {
          options.onConversation?.(scope, message, result.conversationResult, () => {
            if (!options.queue.isRunning() || (isCurrent && !isCurrent())) return false;
            const gate = admissionGuard?.();
            return !gate || gate.journal;
          });
          return { decision, admission: result.admission };
        }
        if (
          !command &&
          decision?.reason === 'silent' &&
          result.admission.status === 'not_needed' &&
          message.isGroupChat &&
          message.isBot === false &&
          !message.hasForwarded &&
          !message.hasOtherAddress &&
          !message.attachments.length &&
          !message.text.trim().startsWith('/') &&
          ['mention', 'reply', 'name'].includes(ordinaryGroupRoute(message) ?? '')
        ) {
          options.onSilentRequest?.(
            scope,
            result.admission.messageId,
            () =>
              options.queue.isRunning() &&
              (!isCurrent || isCurrent()) &&
              admissionGuard?.().journal !== false,
          );
        }
        const replayOnly = !!(
          command?.replayRequest &&
          service?.allowed &&
          (result.admission.status === 'duplicate' ||
            result.admission.status === 'history_unavailable')
        );
        if (
          context &&
          ((result.admission.status === 'not_needed' && decision?.kind === 'service') || replayOnly)
        ) {
          await options.executeCommand?.(
            context,
            commandMessage,
            () => {
              if (isCurrent && !isCurrent()) return false;
              const gate = admissionGuard?.();
              return !gate || gate.journal;
            },
            replayOnly || undefined,
            command ?? undefined,
            isObserving,
          );
        }
        return { decision, admission: result.admission };
      };
      if (recording && options.transcription && !command && message.isBot === false) {
        const gate = admissionGuard?.();
        if (gate?.journal !== false && options.queue.isRunning()) {
          const staged = options.transcription.stage(
            scope,
            record,
            message,
            settings.responseMode,
            gate?.ordinary !== false,
            () => (!isCurrent || isCurrent()) && options.queue.isRunning(),
            async (prepared, id, assignment) => {
              await admit(prepared, id, assignment);
            },
          );
          if (staged?.status === 'unavailable')
            options.onConversation?.(
              scope,
              message,
              { kind: 'notice', text: unverifiedOriginal },
              () =>
                (!isCurrent || isCurrent()) &&
                options.queue.isRunning() &&
                admissionGuard?.().journal !== false,
            );
          if (staged)
            return {
              decision: null,
              admission: {
                status:
                  staged.status === 'duplicate' ? ('duplicate' as const) : ('not_needed' as const),
                messageId: staged.id,
              },
            };
        }
        return admit({
          ...message,
          attachments: message.attachments.map((item) =>
            item.voiceTranscript
              ? { ...item, voiceTranscript: { state: 'absent' as const } }
              : item,
          ),
        });
      }
      return admit(message);
    },
  });
}
