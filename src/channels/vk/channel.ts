import { verifyActivityBatch, type KnownActivityMessage } from './activity-history';
import type { PrivateBridgeStore } from '../../storage/vk-private-bridge';
import type { QuestionnaireInvitationPort } from '../../core/greetings/invitation';
import { penekVkApi, vkPrivateMessages } from './private-bridge';
import { cachedVkChatTitles } from './chat-titles';
import { conversationActivity } from './conversation-activity';
import { waitForVkRead } from './rate-limit';
import type { VkIncoming } from './normalize';
import type {
  ActionCapability,
  PublishedPart,
  CapabilityState,
  ChannelAdapter,
  ChatId,
  ConnectionScope,
  PlatformMessageId,
  SendResult,
  UserId,
} from '../../contracts/index';
import { createHash, randomInt } from 'node:crypto';
import { vkCommandSendId } from './command-delivery';
import type { PublicationGuard, PublicationPort } from '../../core/index';
import type { Storage } from '../../storage/index';
import { createVkSdkApi, readVkHumanMembership } from './api';
import type { VkApi } from './api';
import { vkRecapVerifier } from './recap-recovery';
import { createVkInbound } from './inbound';
import type { VkInboundOptions } from './inbound';
import type { VkPollTransport } from './long-poll';
import { isVkGroupChat, vkRecord } from './normalize';
import { isVkUserId } from '../../contracts/vk-user';
import { createVkOutbound, vkLocalId } from './outbound';
import type { VkInlineKeyboard } from './outbound';
import { createVkIntroduction } from './introduction';
import { createVkAdministrationEvidence } from './administration-evidence';
import { createVkAdministrationDelivery } from './administration-delivery';
import { vkVoiceMessage } from './voice-message';
import { vkMessagePhoto } from './message-photo';
import { vkAttachmentDetails } from './attachment-details';
import { vkMessageDocument } from './message-document';
import { vkAnswerFits, vkMessageLength } from './outbound-text';
import type { waitForVkRetry } from './rate-limit';

export interface VkChannelOptions extends VkInboundOptions {
  readonly personaReplies?: import('../../contracts/persona-reply').PersonaReplies;
  readonly chats: Pick<Storage['chats'], 'get'>;
  readonly owner?: UserId;
  readonly gatewayOwner?: number;
  readonly prepareControlFile?: NonNullable<
    Parameters<typeof createVkOutbound>[0]['prepareControlFile']
  >;
  readonly privateLinked?: (id: string) => boolean;
  readonly privateStore?: PrivateBridgeStore;
}

interface VkChannelDependencies {
  readonly birthdays?: import('../../contracts/adapter').ReadBirthdays;
  readonly moderate?: import('../../contracts/moderation').Moderate;
  readonly buttons?: (peer: number, user: number) => Promise<boolean>;
  readonly actionCatalog?: () => import('./gateway-protocol').ActionCatalog;
  readonly supportsPlan?: (peer: number) => boolean;
  readonly extensions?: (peer: number) => readonly ActionCapability[];
  readonly actions?: NonNullable<ChannelAdapter['actions']>;
  readonly onAction?: NonNullable<ChannelAdapter['onAction']>;
  readonly api?: VkApi;
  readonly transport?: VkPollTransport;
  readonly wait?: typeof waitForVkRetry;
  readonly photoFetch?: typeof globalThis.fetch;
  readonly documentFetch?: typeof globalThis.fetch;
  readonly voiceFetch?: typeof globalThis.fetch;
}

type ControlGuard = PublicationGuard & {
  readonly replyToMessageId?: string;
  readonly replyAuthor?: UserId;
  readonly questionnairePhoto?: import('../../contracts/presentation-image').PresentationImage;
  readonly receivedId?: (messageId: string) => void;
  readonly fileCaption?: string;
};

export function createVkChannel(
  options: VkChannelOptions,
  dependencies: VkChannelDependencies = {},
) {
  const signal = options.signal ?? new AbortController().signal;
  const transportApi =
    dependencies.api ??
    createVkSdkApi(options.groupId, options.token, options.inputSignal ?? signal);
  const api = options.privateStore ? penekVkApi(transportApi, options.privateStore) : transportApi;
  const outbound = createVkOutbound({
    ...(options.personaReplies && { personaReplies: options.personaReplies }),
    groupId: options.groupId,
    api,
    ...(options.prepareControlFile && { prepareControlFile: options.prepareControlFile }),
    ...(dependencies.wait ? { wait: dependencies.wait } : {}),
    ...(options.privateStore && { privateStore: options.privateStore }),
    ...(options.gatewayOwner && { gatewayOwner: options.gatewayOwner }),
  });
  const administrationEvidence = createVkAdministrationEvidence(api, options.groupId);
  function verifyDelivery(chatId: ChatId, isCurrent: () => boolean) {
    const peer = vkLocalId(chatId);
    if (peer === undefined || peer <= 0) return Promise.resolve(false);
    const guard = { signal: options.inputSignal ?? signal, isCurrent };
    return isVkGroupChat(peer)
      ? administrationEvidence.canWriteGroup(chatId, guard)
      : createVkAdministrationDelivery(api, outbound, chatId, options.groupId).canWrite(guard);
  }
  const inbound = createVkInbound(
    {
      ...options,
      verifyDelivery,
      confirmReplacement: (chat, departure, arrival, current) =>
        administrationEvidence.confirmReplacement(chat, departure, arrival, {
          signal: options.inputSignal ?? signal,
          isCurrent: current,
        }),
    },
    {
      api,
      ...(dependencies.transport ? { transport: dependencies.transport } : {}),
    },
  );
  const activity = conversationActivity(outbound, guardFor, inbound.delivery.blocked);
  let invitationMentionsOmitted = 0;

  function guardFor(
    chatId: ChatId,
    scope = options.lifecycle.admissionScope(chatId),
  ): PublicationGuard {
    function isCurrent() {
      return (
        !signal.aborted &&
        !inbound.delivery.blocked(chatId) &&
        options.lifecycle.isAdmissionCurrent(scope)
      );
    }
    return {
      signal,
      isCurrent,
      async allow() {
        if (!isCurrent()) return false;
        const settings = await options.chats.get(scope);
        return isCurrent() && settings?.enabled === true && settings.responseMode !== 'silent';
      },
    };
  }

  async function massMentionsAllowed(
    chatId: ChatId,
    guard: Pick<PublicationGuard, 'signal' | 'isCurrent'>,
    reportFailure = false,
  ) {
    const peer = vkLocalId(chatId);
    if (!peer || !isVkGroupChat(peer) || !guard.isCurrent()) return false;
    try {
      const response = vkRecord(
        await api.request('messages.getConversationsById', { peer_ids: String(peer) }, guard),
      );
      const row =
        Array.isArray(response?.items) && response.items.length === 1
          ? vkRecord(response.items[0])
          : undefined;
      const chat = vkRecord(row?.chat_settings);
      if (reportFailure && (!row || !chat || vkRecord(row.peer)?.id !== peer))
        throw Error('Не удалось проверить права в беседе');
      return (
        guard.isCurrent() &&
        vkRecord(row?.peer)?.id === peer &&
        vkRecord(row?.can_write)?.allowed === true &&
        chat?.state === 'in' &&
        vkRecord(chat.acl)?.can_use_mass_mentions === true
      );
    } catch (error) {
      if (reportFailure) throw error;
      return false;
    }
  }

  async function confirmServicePart(
    scope: ConnectionScope,
    text: string,
    guard: ControlGuard & { readonly beforeSend?: () => boolean },
  ) {
    let receipt: PublishedPart | undefined;
    const outcome = await outbound.send({
      ...guard,
      chatId: scope.chatId,
      kind: 'service',
      text,
      sendId: vkCommandSendId(scope.chatId) ?? randomInt(1, 0x80000000),
      confirmPart(part) {
        receipt = part;
      },
    });
    if (outcome.kind === 'delivered' && receipt) return { kind: 'delivered', receipt } as const;
    return { kind: outcome.kind === 'failed' ? 'failed' : 'unknown' } as const;
  }

  const publicationPort: PublicationPort = Object.freeze({
    async canReply(scope, requestSignal, sourceId, guard, author) {
      const combined = AbortSignal.any([signal, requestSignal]);
      if (inbound.delivery.blocked(scope.chatId) && !(await inbound.delivery.wait(scope, combined)))
        return 'reply_unavailable';
      return outbound.canReply(
        scope.chatId,
        sourceId,
        {
          ...guard,
          signal: combined,
          isCurrent: () =>
            !inbound.delivery.blocked(scope.chatId) &&
            options.lifecycle.isAdmissionCurrent(scope) &&
            (!guard || guard.isCurrent()),
        },
        author,
      );
    },
    async mentionPresent(scope, user, requestSignal) {
      const snapshot = await adapter.humanMembership(scope, requestSignal);
      return snapshot.complete && snapshot.members.some((m) => m.userId === user);
    },
    async publish(input) {
      const combined = AbortSignal.any([signal, input.signal]);
      if (
        inbound.delivery.blocked(input.scope.chatId) &&
        !(await inbound.delivery.wait(input.scope, combined))
      )
        return { kind: 'failed', confirmedParts: 0 };
      if (
        options.lifecycle.wasRecovered?.(input.scope) &&
        !(await verifyDelivery(input.scope.chatId, input.isCurrent))
      )
        return { kind: 'failed', confirmedParts: 0 };
      return outbound.send({
        ...input,
        chatId: input.scope.chatId,
        signal: combined,
        isCurrent: () =>
          !inbound.delivery.blocked(input.scope.chatId) &&
          options.lifecycle.isAdmissionCurrent(input.scope) &&
          input.isCurrent(),
      });
    },
  } satisfies PublicationPort);

  function planCapability(scope: ConnectionScope): 'edit' | 'static' | 'unavailable' {
    const peer = vkLocalId(scope.chatId);
    if (!peer || peer <= 0 || signal.aborted || !options.lifecycle.isAdmissionCurrent(scope))
      return 'unavailable';
    return dependencies.actions &&
      (dependencies.supportsPlan?.(peer) ?? dependencies.extensions?.(peer).includes('edit'))
      ? 'edit'
      : 'static';
  }
  const actions: NonNullable<ChannelAdapter['actions']> = {
    async perform(scope, action, authorized, abort) {
      const rejected = { status: 'rejected' } as const;
      if (
        inbound.delivery.blocked(scope.chatId) &&
        !(await inbound.delivery.wait(scope, abort ?? signal))
      )
        return rejected;
      const allow = async () =>
        !inbound.delivery.blocked(scope.chatId) &&
        (await authorized()) &&
        !inbound.delivery.blocked(scope.chatId);
      if (action.purpose !== 'plan')
        return dependencies.actions?.perform(scope, action, allow, abort) ?? rejected;
      const capability = planCapability(scope);
      if (
        capability === 'unavailable' ||
        !action.target ||
        !action.text?.trim() ||
        !vkAnswerFits(action.text, outbound.answerPrefix(scope.chatId)) ||
        abort?.aborted
      )
        return rejected;
      const peer = vkLocalId(scope.chatId)!;
      if (capability === 'edit') {
        const result = await dependencies.actions!.perform(scope, action, allow, abort);
        if (result.status !== 'confirmed' || action.kind !== 'publish' || !isVkGroupChat(peer))
          return result;
        // Сверка истории сравнивает точную дату исходного сообщения в VK.
        // Время прихода квитанции, даже округлённое, может отличаться.
        const guard = {
          signal: abort ? AbortSignal.any([signal, abort]) : signal,
          isCurrent: () => planCapability(scope) === 'edit',
          allow,
        };
        if (!result.messageId || !guard.isCurrent() || !(await allow()))
          return { status: 'unknown' };
        const timestamp = await outbound.planTimestamp(
          scope.chatId,
          result.messageId,
          action.text,
          action.target,
          guard,
        );
        return timestamp && guard.isCurrent() && (await allow())
          ? { ...result, timestamp }
          : { status: 'unknown' };
      }
      if (
        action.kind !== 'publish' ||
        !action.userId ||
        action.attachments ||
        action.choice ||
        !action.id
      )
        return rejected;
      if (!isVkGroupChat(peer) && action.userId !== scope.chatId) return rejected;
      const guard = {
        signal: abort ? AbortSignal.any([signal, abort]) : signal,
        isCurrent: () => planCapability(scope) === 'static',
        allow,
      };
      if (
        !(await allow()) ||
        !guard.isCurrent() ||
        (await outbound.canReply(scope.chatId, action.target, guard, action.userId)) !== true
      )
        return rejected;
      const digest = createHash('sha256')
        .update(JSON.stringify(['plan', scope.chatId, scope.generation, action.id]))
        .digest();
      const sendId = 1 + (digest.readUInt32BE(0) % 0x7fffffff);
      let receipt: PublishedPart | undefined;
      const text = action.text;
      const deliver = (plan: 'publish' | 'reconcile') =>
        outbound.send({
          ...guard,
          chatId: scope.chatId,
          kind: 'answer',
          authored: true,
          plan,
          text,
          replyToMessageId: action.target!,
          replyAuthor: action.userId!,
          sendId,
          confirmPart(part, last) {
            if (last && part.text === text) receipt = part;
          },
        });
      let result = await deliver(action.reconcileOnly ? 'reconcile' : 'publish');
      if (
        result.kind === 'unknown' &&
        !action.reconcileOnly &&
        guard.isCurrent() &&
        (await allow())
      )
        result = await deliver('reconcile');
      if (result.kind === 'delivered' && receipt)
        return {
          status: 'confirmed',
          messageId: receipt.messageId,
          timestamp: receipt.timestamp,
          version: 1,
        };
      return result.kind === 'failed' ? rejected : { status: 'unknown' };
    },
  };

  const adapter = {
    ...(options.personaReplies && { personaReplies: options.personaReplies }),
    platform: 'vk',
    actions,
    ...(dependencies.onAction && { onAction: dependencies.onAction }),
    messagePhoto: vkMessagePhoto(api, dependencies.photoFetch),
    messageDocument: vkMessageDocument(api, dependencies.documentFetch),
    voiceMessage: vkVoiceMessage(api, options.groupId, dependencies.voiceFetch),
    mentionedPeople(text) {
      return [
        ...new Set(
          Array.from(
            text.matchAll(
              /\[id([1-9]\d*)\|[^[\]\r\n]+\]|(?:^|\s)@id([1-9]\d*)(?=[.,!?]?(?:\s|$))/gu,
            ),
            (match) => `vk:${match[1] ?? match[2]}` as UserId,
          ),
        ),
      ];
    },
    start: inbound.start,
    async capabilities(context) {
      const peer = vkLocalId(context.chatId);
      const user = context.userId === undefined ? undefined : vkLocalId(context.userId);
      const observedMembership = inbound.hasMembershipObservation(context.chatId);
      let send: CapabilityState = 'unknown';
      let present = false;
      if (peer !== undefined) {
        try {
          const guard = guardFor(context.chatId);
          const readGuard = observedMembership
            ? { signal: guard.signal, isCurrent: guard.isCurrent }
            : guard;
          const result = vkRecord(
            await api.request(
              'messages.getConversationsById',
              { peer_ids: String(peer) },
              readGuard,
            ),
          );
          const row = Array.isArray(result?.items)
            ? result.items.map(vkRecord).find((item) => vkRecord(item?.peer)?.id === peer)
            : undefined;
          const allowed = vkRecord(row?.can_write)?.allowed;
          present = vkRecord(row?.chat_settings)?.state === 'in';
          if (!observedMembership || (await guard.allow())) {
            if (allowed === true) send = 'supported';
            else if (allowed === false) send = 'unsupported';
          }
        } catch {
          /* Без актуального ответа возможность остаётся неизвестной. */
        }
      }
      const enabled =
        peer && user && send === 'supported' ? await dependencies.buttons?.(peer, user) : false;
      const membershipEvents: CapabilityState =
        peer === undefined || isVkGroupChat(peer)
          ? present && inbound.hasMembershipObservation(context.chatId)
            ? 'supported'
            : 'unknown'
          : 'unsupported';
      return Object.freeze({
        context: Object.freeze({ ...context }),
        observedAt: Date.now(),
        ...(peer &&
          isVkGroupChat(peer) &&
          present &&
          send === 'supported' &&
          dependencies.extensions?.(peer).includes('reaction') &&
          dependencies.actionCatalog && {
            reactionChoices: dependencies.actionCatalog().reactionChoices,
          }),
        ...(peer &&
          isVkGroupChat(peer) &&
          present &&
          send === 'supported' &&
          dependencies.extensions?.(peer).includes('sticker') &&
          dependencies.actionCatalog && {
            stickerChoices: dependencies.actionCatalog().stickerChoices,
          }),
        support: Object.freeze({
          send,
          reply: send,
          mention: peer !== undefined && isVkGroupChat(peer) ? send : 'unsupported',
          typing: peer !== undefined && peer > 0 && !isVkGroupChat(peer) ? send : 'unknown',
          getUserName: user !== undefined && user > 0 ? 'supported' : 'unknown',
          adminInfo: 'unknown',
          membershipEvents,
          ...(peer &&
            isVkGroupChat(peer) &&
            present &&
            send === 'supported' &&
            dependencies.extensions &&
            Object.fromEntries(
              dependencies
                .extensions(peer)
                .filter((name) => name !== 'buttons' || enabled)
                .map((name) => [name, 'supported']),
            )),
          ...(api.uploadReplyPhoto && { uploadPhoto: send }),
          ...(api.uploadDocument && { uploadDocument: send }),
          directMessage:
            peer !== undefined && user === peer && peer > 0 && !isVkGroupChat(peer)
              ? send
              : 'unknown',
        }),
        maxMessageLength: peer === undefined ? 'unknown' : vkMessageLength,
        textFormats: Object.freeze(['plain'] as const),
      });
    },
    async send(message): Promise<SendResult> {
      const guard = guardFor(message.chatId);
      const ids: PlatformMessageId[] = [];
      const result = await outbound.send({
        ...message,
        ...guard,
        kind: 'answer',
        confirmPart(part) {
          if (!guard.isCurrent()) throw new Error('VK send: stale connection');
          ids.push(part.messageId);
        },
      });
      const [first, ...rest] = ids;
      if (result.kind !== 'delivered' || first === undefined)
        throw new Error(`VK send: ${result.kind}`);
      return Object.freeze([first, ...rest]);
    },
    async sendTyping(chatId) {
      try {
        await outbound.sendTyping(chatId, guardFor(chatId));
      } catch {
        activity.failedTyping();
      }
    },
    async humanMembership(scope, requestSignal) {
      const peer = vkLocalId(scope.chatId);
      if (peer === undefined) return { complete: false };
      return readVkHumanMembership(api.request, peer, {
        signal: AbortSignal.any([signal, requestSignal]),
        isCurrent: () => options.lifecycle.isAdmissionCurrent(scope),
      });
    },
    async getUserName(userId) {
      const id = vkLocalId(userId);
      return id === undefined ? null : api.getUserName(id);
    },
  } satisfies ChannelAdapter;

  return Object.freeze({
    ...adapter,
    planCapability,
    planAuthor: ('vk:-' + options.groupId) as UserId,
    answerPrefix(
      scope: ConnectionScope,
      mention?: import('../../contracts/adapter').ParticipantMention,
    ) {
      return outbound.answerPrefix(scope.chatId, mention);
    },
    privateMessages: (peer: number) =>
      vkPrivateMessages(transportApi, options.groupId, peer, dependencies),
    verifyParticipantActivity(peer: number, rows: KnownActivityMessage[], current: () => boolean) {
      return verifyActivityBatch(api, peer, rows, current, signal);
    },
    verifyRecapMessages: vkRecapVerifier(api, options.groupId, signal, verifyDelivery),
    verifyMemeMessages: vkRecapVerifier(api, options.groupId, signal, verifyDelivery, {
      owner: options.gatewayOwner ?? options.privateStore?.peer,
    }),
    attachmentDetails: vkAttachmentDetails(api),
    administrationEvidence,
    moderate: dependencies.moderate,
    async controlMembers(scope: ConnectionScope, requestSignal: AbortSignal) {
      const peer = vkLocalId(scope.chatId);
      if (peer === undefined) return { complete: false } as const;
      return readVkHumanMembership(
        api.request,
        peer,
        {
          signal: AbortSignal.any([signal, requestSignal]),
          isCurrent: () => options.lifecycle.isAdmissionCurrent(scope),
        },
        true,
      );
    },
    retryGroups: inbound.retryGroups,
    administrationDelivery: options.owner
      ? createVkAdministrationDelivery(api, outbound, options.owner, options.groupId)
      : undefined,
    async sendPersonalFile(sender: UserId, data: Buffer, guard: PublicationGuard) {
      const peer = vkLocalId(sender);
      if (
        !api.uploadPrivateDocument ||
        !peer ||
        peer <= 0 ||
        isVkGroupChat(peer) ||
        !guard.isCurrent() ||
        !(await guard.allow?.())
      )
        return false;
      if (
        !(await createVkAdministrationDelivery(api, outbound, sender, options.groupId).canWrite(
          guard,
        )) ||
        !(await guard.allow()) ||
        !guard.isCurrent()
      )
        return false;
      const attachment = await api.uploadPrivateDocument(peer, data);
      if (
        !/^doc-?\d+_\d+(?:_[a-zA-Z0-9]+)?$/u.test(attachment) ||
        !guard.isCurrent() ||
        !(await guard.allow?.())
      )
        return false;
      if (
        options.gatewayOwner ||
        (options.privateStore?.peer === peer && options.privateStore.link()?.epoch)
      )
        return (
          (
            await outbound.send({
              ...guard,
              chatId: sender,
              kind: 'answer',
              text: 'Ваши данные.',
              mediaReferences: attachment,
              confirmPart() {},
            })
          ).kind === 'delivered'
        );
      const result = await api.request(
        'messages.send',
        { peer_id: peer, attachment, random_id: vkCommandSendId(peer) ?? randomInt(1, 0x80000000) },
        guard,
      );
      return typeof result === 'number' && result > 0;
    },
    async verifiedProfileReply(message: VkIncoming, guard: PublicationGuard) {
      if (message.peerId !== message.authorId || isVkGroupChat(message.peerId) || !message.reply)
        return null;
      const reply = (await api.enrich(message, guard)).verifiedReply;
      return reply?.authorId === -options.groupId && reply.cmid === message.reply.cmid
        ? String(reply.cmid)
        : null;
    },
    massMentionsAllowed,
    checkReminderSource: async (...args: Parameters<typeof outbound.canReply>) =>
      (await outbound.canReply(...args)) === true,
    async sendGroupReminder(
      scope: ConnectionScope,
      text: string,
      sendId: number,
      receivedId: (id: string) => void,
      guard: PublicationGuard & { beforeSend(): boolean },
      personal?: { messageId: string; author: UserId; digest: string },
    ) {
      if (
        !personal &&
        !(await massMentionsAllowed(scope.chatId, {
          signal: guard.signal,
          isCurrent: guard.isCurrent,
        }))
      )
        return 'failed' as const;
      const outcome = await outbound.send({
        ...guard,
        chatId: scope.chatId,
        kind: personal ? 'answer' : 'service',
        text,
        ...(personal
          ? {
              replyAuthor: personal.author,
              replyToMessageId: personal.messageId,
              replyDigest: personal.digest,
            }
          : { massReminder: true as const }),
        sendId,
        receivedId,
        confirmPart() {},
      });
      return outcome.kind === 'failed' ? (outcome.wordingFailure ?? outcome.kind) : outcome.kind;
    },
    confirmGroupReminder: outbound.confirmService,
    reminderDelivery(recipient: UserId) {
      return createVkAdministrationDelivery(api, outbound, recipient, options.groupId);
    },
    privateControlDelivery(sender: UserId, text: string, guard: PublicationGuard) {
      return createVkAdministrationDelivery(api, outbound, sender, options.groupId).deliver(
        text,
        guard,
      );
    },
    chatTitles: cachedVkChatTitles(api.request, signal),
    async memberNames(ids: readonly UserId[]) {
      const names = new Map<UserId, string>();
      const lookups = ids.map(async (user) => {
        const name = await adapter.getUserName(user);
        if (name)
          names.set(
            user,
            Array.from(name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim())
              .slice(0, 256)
              .join(''),
          );
      });
      await waitForVkRead(
        Promise.all(lookups),
        AbortSignal.any([signal, AbortSignal.timeout(1500)]),
      ).catch(() => undefined);
      return new Map(names);
    },
    async groupTitle(chatId: ChatId, guard: PublicationGuard): Promise<string | null> {
      const peer = vkLocalId(chatId);
      if (peer === undefined || !isVkGroupChat(peer) || !guard.isCurrent()) return null;
      try {
        const result = vkRecord(
          await api.request('messages.getConversationsById', { peer_ids: String(peer) }, guard),
        );
        const row =
          Array.isArray(result?.items) && result.items.length === 1
            ? vkRecord(result.items[0])
            : undefined;
        const settings = vkRecord(row?.chat_settings);
        return vkRecord(row?.peer)?.id === peer && typeof settings?.title === 'string'
          ? settings.title
          : null;
      } catch {
        return null;
      }
    },
    async replyPrivateControl(
      sender: UserId,
      text: string,
      guard: PublicationGuard,
      inlineKeyboard?: VkInlineKeyboard,
    ) {
      await createVkAdministrationDelivery(api, outbound, sender, options.groupId).reply(
        text,
        guard,
        inlineKeyboard,
      );
    },
    async replyGroupControl(scope: ConnectionScope, text: string, guard: ControlGuard) {
      if (guard.isCurrent()) {
        await outbound.send({
          ...guard,
          chatId: scope.chatId,
          text,
          kind: 'answer',
          confirmPart() {},
        });
      }
    },
    async deliverGroupControl(
      scope: ConnectionScope,
      text: string,
      guard: ControlGuard,
    ): Promise<PublishedPart | null> {
      const peer = vkLocalId(scope.chatId);
      if (peer === undefined || !isVkGroupChat(peer) || !guard.isCurrent()) return null;
      const outcome = await confirmServicePart(scope, text, guard);
      return outcome.kind === 'delivered' ? outcome.receipt : null;
    },
    birthdays: dependencies.birthdays,
    async deliverBirthday(
      scope: ConnectionScope,
      text: string,
      guard: PublicationGuard,
      part: import('../../contracts/index').PublicationPartState,
    ) {
      const peer = vkLocalId(scope.chatId);
      if (!peer || !isVkGroupChat(peer) || !guard.isCurrent()) return 'failed' as const;
      const outcome = await outbound.send({
        ...guard,
        chatId: scope.chatId,
        kind: 'service',
        text,
        sendId: part.sendId,
        recapPart: () => part,
        confirmPart() {},
      });
      return outcome.kind;
    },
    async deliverQuestionnairePart(scope: ConnectionScope, text: string, guard: ControlGuard) {
      const id = vkLocalId(scope.chatId);
      if (id === undefined || id <= 0 || !guard.isCurrent()) return { kind: 'failed' } as const;
      if (
        !isVkGroupChat(id) &&
        !(await createVkAdministrationDelivery(
          api,
          outbound,
          scope.chatId,
          options.groupId,
        ).canWrite(guard))
      )
        return { kind: 'failed' } as const;
      return confirmServicePart(scope, text, { ...guard, beforeSend: guard.isCurrent });
    },
    questionnaireMention(text: string): UserId | null {
      const bracket = /^\[id([1-9]\d*)\|[^[\]\r\n]+\]$/u.exec(text);
      const plain = /^@id([1-9]\d*)$/u.exec(text);
      const id = bracket?.[1] ?? plain?.[1];
      if (!id) return null;
      const user = `vk:${id}` as const;
      return isVkUserId(user) ? user : null;
    },
    async sendGreeting(
      scope: ConnectionScope,
      text: string,
      sendId: number,
      guard: import('../../core/chat-onboarding/ports').IntroductionGuard & {
        beforeSend(): boolean;
      },
      confirmPart: (part: PublishedPart) => void,
    ) {
      const id = vkLocalId(scope.chatId);
      if (id === undefined || !isVkGroupChat(id)) return 'failed' as const;
      const result = await outbound.send({
        ...guard,
        chatId: scope.chatId,
        kind: 'service',
        authored: true,
        text,
        sendId,
        confirmPart,
      });
      return result.kind;
    },
    async sendQuestionnaireInvitation(
      ...args: Parameters<QuestionnaireInvitationPort['sendInvitation']>
    ) {
      const [scope, sendId, guard, prepare, receivedId, confirmPart] = args;
      const result = await outbound.sendInvitation({
        ...guard,
        chatId: scope.chatId,
        sendId,
        prepare,
        receivedId,
        confirmPart,
        onOmitted(count) {
          invitationMentionsOmitted += count;
        },
      });
      return result.kind;
    },
    confirmQuestionnaireInvitation(
      ...[scope, receipt, guard]: Parameters<QuestionnaireInvitationPort['confirmInvitation']>
    ) {
      return outbound.invitationReceipt(scope.chatId, receipt, guard);
    },
    introduction: options.owner
      ? createVkIntroduction({
          ...(options.privateLinked && { privateLinked: options.privateLinked }),
          owner: options.owner,
          groupId: options.groupId,
          api,
          outbound,
        })
      : undefined,
    startRouted: inbound.startRouted,
    historyReady: inbound.historyReady,
    waitForDelivery: inbound.delivery.wait,
    markRead: activity.markRead,
    showTyping: activity.showTyping,
    publicationPort,
    stats: () =>
      Object.freeze({ ...inbound.stats(), ...activity.stats(), invitationMentionsOmitted }),
  });
}
