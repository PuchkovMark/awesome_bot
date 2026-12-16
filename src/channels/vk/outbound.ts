import type { PrivateBridgeStore } from '../../storage/vk-private-bridge';
import { randomInt, createHash } from 'node:crypto';
import type { QuestionnaireInvitationDispatch } from '../../core/greetings/invitation';
import type { OutgoingMessage, PublishedPart } from '../../contracts/index';
import { VkApiError, vkErrorCode, vkReadRetryable } from './api';
import type { GeneratedPhotoPublication } from '../../contracts/image-generation';
import type { PresentationImage } from '../../contracts/presentation-image';
import type { DocumentPublication } from '../../contracts/message-document';
import type { VoicePublication } from '../../contracts/voice-message';
import type { VkApi } from './api';
import {
  vkAddressedText,
  attachmentReference,
  isVkGroupChat,
  vkCmid,
  vkId,
  vkRecord,
} from './normalize';
import {
  splitVkText,
  vkMentionParts,
  groupReminderText,
  penekPrefix,
  vkMessageLength,
} from './outbound-text';
import { VkRequestCancelled, waitForVkRead, waitForVkRetry } from './rate-limit';
import type { VkRequestGuard } from './rate-limit';
import { formatQuestionnaireInvitation } from './questionnaire-invitation';
import { vkCommandSendId } from './command-delivery';

const rejected = new Set([5, 6, 7, 15, 27, 100, 900, 901, 902, 910, 914, 917, 921, 925, 927, 932]);
const issuedIdsLimit = 65_536;

type SendOutcome =
  | { readonly kind: 'delivered'; readonly confirmedParts: number }
  | {
      readonly kind: 'failed' | 'unknown';
      readonly confirmedParts: number;
      readonly recipientUnavailable?: true;
    };

export interface VkInlineKeyboard {
  readonly json: string;
  readonly fallbackText: string;
}

// Проверенное окно повторной отправки VK с тем же random_id.
export const vkReplayWindowMs = 14_000;

export interface VkSendRequest extends OutgoingMessage, VkRequestGuard {
  readonly kind: 'answer' | 'notice' | 'service';
  readonly ownerEpoch?: string;
  readonly massReminder?: true;
  readonly mention?: import('../../contracts/adapter').ParticipantMention;
  readonly replyAuthor?: PublishedPart['userId'];
  readonly replyDigest?: string;
  readonly inlineKeyboard?: VkInlineKeyboard;
  readonly voice?: VoicePublication;
  readonly document?: DocumentPublication;
  readonly generatedPhoto?: GeneratedPhotoPublication;
  readonly foundPhotos?: import('../../contracts/presentation-image').FoundPhotoPublication;
  readonly mediaReferences?: string;
  readonly sendId?: number;
  readonly replayUntil?: number;
  readonly receivedId?: (messageId: string) => void;
  readonly recapPart?: (
    ordinal: number,
    text: string,
  ) => import('../../contracts/index').PublicationPartState;
  readonly confirmPart: (
    part: PublishedPart,
    last?: true,
    ordinal?: number,
  ) => void | Promise<void>;
}

interface VkInvitationRequest extends VkRequestGuard {
  readonly chatId: OutgoingMessage['chatId'];
  readonly sendId: number;
  readonly prepare: () => QuestionnaireInvitationDispatch | null;
  readonly onOmitted: (count: number) => void;
  readonly receivedId?: (messageId: string) => void;
  readonly confirmPart: VkSendRequest['confirmPart'];
}

interface VkMessage {
  readonly cmid: number;
  readonly author: number;
  readonly date: number;
  readonly text: string;
  readonly reply: Record<string, unknown> | undefined;
  readonly voice: string | undefined;
  readonly media: string | undefined;
}

export function vkLocalId(value: string): number | undefined {
  if (!value.startsWith('vk:')) return undefined;
  const id = vkId(Number(value.slice(3)));
  return id !== undefined && value === `vk:${id}` ? id : undefined;
}

function localMessageId(value: string | undefined): number | undefined {
  const id = vkCmid(Number(value));
  return id !== undefined && value === String(id) ? id : undefined;
}

function confirmedVoice(row: Record<string, unknown> | undefined): string | undefined {
  if (!Array.isArray(row?.attachments) || row.attachments.length !== 1) return;
  const attachment = vkRecord(row.attachments[0]);
  const audio = vkRecord(attachment?.audio_message);
  if (attachment?.type !== 'audio_message' || !vkCmid(audio?.duration)) return;
  if (
    ![audio?.link_ogg, audio?.link_mp3].some(
      (link) => typeof link === 'string' && link.startsWith('https://'),
    )
  )
    return;
  return attachmentReference(audio);
}

function confirmedMedia(row: Record<string, unknown> | undefined): string | undefined {
  if (!Array.isArray(row?.attachments) || row.attachments.length < 1 || row.attachments.length > 3)
    return;
  const identities: string[] = [];
  for (const value of row.attachments) {
    const item = vkRecord(value);
    if (item?.type !== 'doc' && item?.type !== 'photo') return;
    const ref = attachmentReference(vkRecord(item[item.type]));
    if (!ref) return;
    identities.push(item.type + ref.replace(':', '_'));
  }
  return identities.join(',');
}

export function createVkOutbound(options: {
  readonly groupId: number;
  readonly api: Pick<VkApi, 'request' | 'uploadDocument' | 'uploadReplyPhoto'>;
  readonly wait?: typeof waitForVkRetry;
  readonly privateStore?: PrivateBridgeStore;
  readonly gatewayOwner?: number;
}) {
  const { groupId } = options;
  const request = options.api.request;
  const privateStore = options.privateStore;
  function linked(peer: number) {
    return privateStore?.community === groupId && privateStore.peer === peer
      ? privateStore.link()?.epoch
      : undefined;
  }
  const wait = options.wait ?? waitForVkRetry;
  const issuedIds = new Set<number>();

  function nextRandomId(): number {
    let id: number;
    do {
      id = randomInt(1, 2_147_483_648);
    } while (issuedIds.has(id));
    if (issuedIds.size >= issuedIdsLimit) {
      const oldest = issuedIds.values().next().value;
      if (oldest !== undefined) issuedIds.delete(oldest);
    }
    issuedIds.add(id);
    return id;
  }

  async function lookup(
    peer: number,
    cmid: number,
    guard: VkRequestGuard,
  ): Promise<VkMessage | undefined> {
    if (guard.signal?.aborted) throw new VkRequestCancelled();
    const response = vkRecord(
      await waitForVkRead(
        request(
          'messages.getByConversationMessageId',
          {
            peer_id: peer,
            conversation_message_ids: String(cmid),
          },
          guard,
        ),
        guard.signal,
      ),
    );
    if (!Array.isArray(response?.items)) return undefined;
    const matched = response.items
      .map(vkRecord)
      .filter((row) => row?.peer_id === peer && row.conversation_message_id === cmid);
    const row = matched.length === 1 ? matched[0] : undefined;
    const author = vkId(row?.from_id);
    if (
      !row ||
      !author ||
      typeof row.date !== 'number' ||
      row.date <= 0 ||
      !Number.isSafeInteger(row.date * 1000) ||
      !Number.isSafeInteger(row.date) ||
      typeof row.text !== 'string'
    )
      return undefined;
    if ([row.is_deleted, row.deleted].some((flag) => flag != null && flag !== 0 && flag !== false))
      return;
    const epoch = author === -groupId && linked(peer);
    const signed = epoch && privateStore?.owner.author(epoch, cmid)?.role === 'bot';
    return {
      cmid,
      author,
      date: row.date,
      text:
        signed && row.text.startsWith(penekPrefix)
          ? row.text.slice(penekPrefix.length)
          : signed && row.text === penekPrefix.trim()
            ? ''
            : row.text,
      reply: vkRecord(row.reply_message),
      voice: confirmedVoice(row),
      media: confirmedMedia(row),
    };
  }

  async function lookupConfirmed(
    peer: number,
    cmid: number,
    guard: VkRequestGuard,
  ): Promise<VkMessage | undefined> {
    for (let retry = 0; ; retry++) {
      try {
        const row = await lookup(peer, cmid, guard);
        if (row || retry >= 2) return row;
      } catch (error) {
        if (!vkReadRetryable(error) || retry >= 2) return undefined;
      }
      try {
        await wait(retry, guard.signal);
      } catch {
        return undefined;
      }
    }
  }

  async function sendPart(
    peer: number,
    text: string,
    parent: VkMessage | undefined,
    input: VkSendRequest,
    invitation?: VkInvitationRequest,
    notify = false,
    index = 0,
  ) {
    const sendId = input.sendId;
    const replayUntil = input.replayUntil;
    const readGuard =
      replayUntil === undefined
        ? input
        : {
            ...input,
            isCurrent: () => Date.now() < replayUntil && (!input.isCurrent || input.isCurrent()),
          };
    const params = {
      peer_ids: String(peer),
      message: text,
      random_id: sendId ?? vkCommandSendId(peer) ?? nextRandomId(),
      dont_parse_links: 1,
      disable_mentions: notify ? 0 : 1,
      ...(input.mediaReferences && { attachment: input.mediaReferences }),
      ...(input.voice && { attachment: 'audio_message' + input.voice.reference.replace(':', '_') }),
      ...(input.inlineKeyboard ? { keyboard: input.inlineKeyboard.json } : {}),
      ...(parent
        ? {
            forward: JSON.stringify({
              peer_id: peer,
              conversation_message_ids: [parent.cmid],
              is_reply: true,
            }),
          }
        : {}),
    };
    const guard = invitation
      ? {
          ...readGuard,
          beforeSend() {
            const prepared = invitation.prepare();
            if (!prepared) return false;
            const content = formatQuestionnaireInvitation(prepared);
            if (!content || !prepared.reserve(content.stage, content.text)) return false;
            params.message = content.text;
            params.disable_mentions = content.notify ? 0 : 1;
            invitation.onOmitted(content.omitted);
            return true;
          },
        }
      : readGuard;
    for (let retry = 0; ; retry++) {
      try {
        if (guard.signal?.aborted || (guard.isCurrent && !guard.isCurrent()))
          throw new VkRequestCancelled();
        const epoch = input.ownerEpoch;
        if ((linked(peer) ?? undefined) !== epoch) throw new VkRequestCancelled();
        if (epoch) {
          const source =
            input.replyToMessageId && !input.sendId
              ? 'bot:' + input.kind + ':' + input.replyToMessageId
              : 'bot:' + params.random_id;
          const part = privateStore!.owner.reserve(
            epoch,
            source,
            index,
            { role: 'bot' },
            params.random_id,
          );
          if (!part) throw new VkRequestCancelled();
          if (part.received) return { cmid: part.received, text: params.message };
          params.random_id = part.send_id;
          if (part.started_at && Date.now() - part.started_at >= vkReplayWindowMs)
            throw new VkApiError(undefined);
          if (!part.started_at && !privateStore!.owner.start(epoch, part.send_id))
            throw new VkRequestCancelled();
        }
        const wire = epoch
          ? {
              ...params,
              message: params.message ? penekPrefix + params.message : penekPrefix.trim(),
            }
          : params;
        const response = await request(
          'messages.send',
          wire,
          input.kind === 'answer' && !params.attachment && !params.keyboard
            ? { ...guard, ordinaryReply: true }
            : guard,
        );
        const item =
          Array.isArray(response) && response.length === 1 ? vkRecord(response[0]) : undefined;
        if (item?.peer_id !== peer) throw new VkApiError(undefined);
        const cmid = vkCmid(item.conversation_message_id);
        if (item.error !== undefined) {
          const hasReceipt = cmid !== undefined || vkCmid(item.message_id) !== undefined;
          throw new VkApiError(
            hasReceipt ? undefined : vkErrorCode(vkRecord(item.error)?.error_code),
          );
        }
        if (!cmid || (epoch && !privateStore!.owner.confirm(epoch, params.random_id, cmid)))
          throw new VkApiError(undefined);
        return { cmid, text: params.message };
      } catch (error) {
        if (
          params.keyboard &&
          input.inlineKeyboard &&
          error instanceof VkApiError &&
          (error.code === 911 || error.code === 912)
        ) {
          delete params.keyboard;
          params.message = input.inlineKeyboard.fallbackText;
          params.random_id = vkCommandSendId(peer) ?? nextRandomId();
          continue;
        }
        if (
          invitation ||
          replayUntil !== undefined ||
          !(error instanceof VkApiError) ||
          error.code !== 6 ||
          retry >= 2
        )
          throw error;
        await wait(retry, guard.signal);
      }
    }
  }

  async function sendAttachment(
    peer: number,
    parent: VkMessage,
    input: VkSendRequest,
    part: import('../../contracts/index').PublicationPartState,
    caption: string,
    readAttachment: (row: Record<string, unknown> | undefined) => string | undefined,
    expectedAttachment: string,
    matchesAttachment: (observed: VkMessage) => boolean,
    observedThrough?: string | null,
    documents?: PublishedPart['documents'],
  ): Promise<SendOutcome> {
    const failed = { kind: 'failed', confirmedParts: 0 } as const;
    const unknown = { kind: 'unknown', confirmedParts: 0 } as const;
    const matches = (observed: VkMessage | undefined) =>
      observed?.author === -groupId &&
      matchesAttachment(observed) &&
      (observed.text === caption ||
        (input.ownerEpoch !== undefined &&
          observed.text === (caption ? penekPrefix + caption : penekPrefix.trim()))) &&
      observed.reply?.conversation_message_id === parent.cmid &&
      observed.reply.from_id === parent.author &&
      observed.reply.date === parent.date;

    async function reconcile(attemptedAt: number) {
      const known = localMessageId(observedThrough ?? undefined) ?? parent.cmid;
      const start = Math.max(parent.cmid + 1, known - 10);
      // Для токена сообщества в беседе доступно чтение по локальным номерам.
      const count = 100;
      try {
        const ids = Array.from({ length: count }, (_, index) => start + index).join(',');
        const response = vkRecord(
          await waitForVkRead(
            request(
              'messages.getByConversationMessageId',
              {
                peer_id: peer,
                conversation_message_ids: ids,
              },
              input,
            ),
            input.signal,
          ),
        );
        if (!Array.isArray(response?.items)) return;
        const found = response.items
          .map(vkRecord)
          .filter(
            (row) =>
              row?.peer_id === peer &&
              row.from_id === -groupId &&
              typeof row.date === 'number' &&
              row.date >= Math.floor(attemptedAt / 1000) &&
              readAttachment(row) === expectedAttachment,
          );
        if (found.length !== 1) return;
        const cmid = vkCmid(found[0]?.conversation_message_id);
        if (cmid) return await lookupConfirmed(peer, cmid, input);
      } catch {
        return;
      }
    }

    let observed: VkMessage | undefined;
    if (part.receipt !== null) {
      const id = localMessageId(part.receipt);
      if (id !== undefined) observed = await lookupConfirmed(peer, id, input);
    }
    if (!matches(observed) && part.attemptedAt !== null)
      observed = await reconcile(part.attemptedAt);
    if (part.attemptedAt === null && part.receipt === null) {
      let attempted = false;
      try {
        const sent = await sendPart(peer, caption, parent, {
          ...input,
          sendId: part.sendId,
          beforeSend() {
            if (input.beforeSend?.() === false) return false;
            part.attempted();
            attempted = true;
            return true;
          },
        });
        part.received(String(sent.cmid));
        observed = await lookupConfirmed(peer, sent.cmid, input);
      } catch (error) {
        if (!attempted || (error instanceof VkApiError && rejected.has(error.code ?? 0)))
          return failed;
        observed = await reconcile(part.attemptedAt ?? Date.now());
      }
    }
    if (!observed || !matches(observed) || input.signal?.aborted || input.isCurrent?.() === false)
      return unknown;
    if (input.beforeSend?.() === false) return unknown;
    if (
      input.ownerEpoch &&
      !privateStore!.owner.confirm(input.ownerEpoch, part.sendId, observed.cmid)
    )
      return unknown;
    part.received(String(observed.cmid));
    await input.confirmPart(
      {
        messageId: String(observed.cmid),
        userId: `vk:${observed.author}`,
        authorName: '',
        text: input.text,
        timestamp: observed.date * 1000,
        replyToMessageId: String(parent.cmid),
        ...(documents && { documents }),
      },
      true,
    );
    return { kind: 'delivered', confirmedParts: 1 };
  }

  async function preparePhoto(
    peer: number,
    input: VkSendRequest,
    photo: PresentationImage,
    uploaded: () => string | null,
    remember: (attachment: string) => void,
  ) {
    if (!options.api.uploadReplyPhoto) return;
    for (let retry = 0; retry <= 2; retry++) {
      if (
        input.signal?.aborted ||
        input.isCurrent?.() === false ||
        (input.allow && !(await input.allow()))
      )
        return;
      const existing = uploaded();
      if (existing) return existing;
      try {
        const attachment = await waitForVkRead(
          options.api.uploadReplyPhoto(peer, photo),
          input.signal,
        );
        if (
          input.signal?.aborted ||
          input.isCurrent?.() === false ||
          !/^photo-?[1-9]\d*_[1-9]\d*(?:_[A-Za-z0-9_-]+)?$/u.test(attachment)
        )
          return;
        remember(attachment);
        return attachment;
      } catch (error) {
        if (!vkReadRetryable(error) || retry === 2) return;
        await wait(retry, input.signal).catch(() => {});
      }
    }
  }

  async function send(
    input: VkSendRequest,
    invitation?: VkInvitationRequest,
  ): Promise<SendOutcome> {
    const peer = vkLocalId(input.chatId);
    if (peer === undefined || (invitation && !isVkGroupChat(peer)))
      return { kind: 'failed', confirmedParts: 0 };
    const epoch = linked(peer);
    if (epoch) {
      const prior = input;
      input = {
        ...input,
        ownerEpoch: epoch,
        isCurrent: () => privateStore!.owner.current(epoch) && prior.isCurrent?.() !== false,
      };
    }
    const textLimit =
      vkMessageLength.value -
      (epoch || options.gatewayOwner === peer ? Buffer.byteLength(penekPrefix) : 0);
    const account = input.mention && vkLocalId(input.mention.user);
    if (
      input.mention &&
      (!account ||
        account < 0 ||
        isVkGroupChat(account) ||
        !isVkGroupChat(peer) ||
        input.kind !== 'answer')
    )
      return { kind: 'failed', confirmedParts: 0 };
    if (
      input.massReminder &&
      (input.kind !== 'service' ||
        !isVkGroupChat(peer) ||
        !input.sendId ||
        !input.beforeSend ||
        input.mention ||
        input.replyToMessageId ||
        !input.text.trim() ||
        [...input.text].length > 500)
    )
      return { kind: 'failed', confirmedParts: 0 };
    const chunks = input.massReminder
      ? [groupReminderText(input.text)]
      : account && input.mention
        ? vkMentionParts(account, input.mention.name, input.text)
        : invitation || input.voice
          ? ['']
          : splitVkText(input.text, textLimit);
    const replyId = localMessageId(input.replyToMessageId);
    if (
      chunks.length === 0 ||
      (input.inlineKeyboard &&
        (chunks.length !== 1 ||
          splitVkText(input.inlineKeyboard.fallbackText, textLimit).length !== 1)) ||
      (input.replyToMessageId !== undefined && replyId === undefined) ||
      (input.kind === 'notice' && (chunks.length !== 1 || replyId === undefined)) ||
      (input.kind === 'service' &&
        (chunks.length !== 1 ||
          replyId !== undefined ||
          input.sendId === undefined ||
          !Number.isInteger(input.sendId) ||
          input.sendId <= 0 ||
          input.sendId > 0x7fffffff))
    ) {
      return { kind: 'failed', confirmedParts: 0 };
    }
    let parent: VkMessage | undefined;
    if (replyId !== undefined) {
      try {
        parent = await lookup(peer, replyId, input);
      } catch {
        /* Перед отправкой проверяется область источника. */
      }
      if (
        !parent ||
        (input.replyAuthor && input.replyAuthor !== 'vk:' + parent.author) ||
        (input.replyDigest &&
          input.replyDigest !==
            createHash('sha256')
              .update(vkAddressedText(parent.text, groupId).withoutMention.trim())
              .digest('hex'))
      )
        return {
          kind: 'failed',
          confirmedParts: 0,
          ...(input.replyAuthor && { recipientUnavailable: true as const }),
        };
    }
    if (input.voice) {
      if (!parent || input.kind !== 'answer') return { kind: 'failed', confirmedParts: 0 };
      const { reference, part } = input.voice;
      if (!/^-?[1-9]\d*:[1-9]\d*$/u.test(reference)) return { kind: 'failed', confirmedParts: 0 };
      return sendAttachment(
        peer,
        parent,
        input,
        part,
        '',
        confirmedVoice,
        reference,
        (observed) => observed.voice === reference,
        part.observedThrough,
      );
    }
    if (input.generatedPhoto) {
      const failed = { kind: 'failed', confirmedParts: 0 } as const;
      if (!parent || input.kind !== 'answer' || chunks.length !== 1) return failed;
      const { photo, uploaded, rememberUpload, part } = input.generatedPhoto;
      const reference = await preparePhoto(peer, input, photo, uploaded, rememberUpload);
      if (!reference) return failed;
      const identity = reference.split('_').slice(0, 2).join('_');
      return sendAttachment(
        peer,
        parent,
        { ...input, mediaReferences: reference },
        part,
        input.text,
        confirmedMedia,
        identity,
        (observed) => observed.media === identity,
      );
    }
    if (input.foundPhotos) {
      const failed = { kind: 'failed', confirmedParts: 0 } as const;
      const publication = input.foundPhotos;
      if (
        !parent ||
        input.kind !== 'answer' ||
        chunks.length !== 1 ||
        !publication.photos.length ||
        publication.photos.length > 3
      )
        return failed;
      const attachments: string[] = [];
      for (const [index, photo] of publication.photos.entries()) {
        const reference = await preparePhoto(
          peer,
          input,
          photo,
          () => publication.uploaded(index),
          (attachment) => publication.rememberUpload(index, attachment),
        );
        if (!reference) return failed;
        attachments.push(reference);
      }
      const references = attachments.join(',');
      const identity = attachments
        .map((reference) => reference.split('_').slice(0, 2).join('_'))
        .join(',');
      return sendAttachment(
        peer,
        parent,
        { ...input, mediaReferences: references },
        publication.part,
        publication.imageOnly ? '' : input.text,
        confirmedMedia,
        identity,
        (observed) => observed.media === identity,
      );
    }
    if (input.document) {
      const failed = { kind: 'failed', confirmedParts: 0 } as const;
      const { files, replyPhoto, uploadedPhoto, rememberPhoto, part } = input.document;
      if (
        !parent ||
        input.kind !== 'answer' ||
        chunks.length !== 1 ||
        !files.length ||
        files.length > 2 ||
        !options.api.uploadDocument ||
        input.signal?.aborted ||
        input.isCurrent?.() === false ||
        (input.allow && !(await input.allow()))
      )
        return failed;
      const attachments: string[] = [];
      for (const entry of files) {
        if (input.signal?.aborted || input.isCurrent?.() === false) return failed;
        let reference = entry.uploaded();
        if (!reference) {
          try {
            reference = await waitForVkRead(
              options.api.uploadDocument(peer, entry.file),
              input.signal,
            );
            if (
              input.signal?.aborted ||
              input.isCurrent?.() === false ||
              !/^doc-?[1-9]\d*_[1-9]\d*(?:_[A-Za-z0-9]+)?$/u.test(reference)
            )
              return failed;
            entry.rememberUpload(reference);
          } catch {
            return failed;
          }
        }
        attachments.push(reference);
      }
      if (replyPhoto) {
        const photo = await preparePhoto(peer, input, replyPhoto, uploadedPhoto, rememberPhoto);
        if (!photo) return failed;
        attachments.push(photo);
      }
      const references = attachments
        .slice(0, files.length)
        .map((item) => item.slice(3).split('_').slice(0, 2).join(':'));
      const word = files.findIndex(({ file }) => file.name === 'document.docx');
      const preferred =
        word >= 0 && files.some(({ file }) => file.name === 'document.pdf')
          ? references[word]
          : undefined;
      const referenceId = attachments
        .map((item) => item.split('_').slice(0, 2).join('_'))
        .join(',');
      return sendAttachment(
        peer,
        parent,
        { ...input, mediaReferences: attachments.join(',') },
        part,
        input.text,
        confirmedMedia,
        referenceId,
        (observed) => observed.media === referenceId,
        undefined,
        { references, ...(preferred && { preferred }) },
      );
    }
    const confirmedIds = new Set<number>();
    for (const [index, chunk] of chunks.entries()) {
      const confirmedParts = confirmedIds.size;
      const expectedParent = confirmedParts === 0 ? parent : undefined;
      let sent: Awaited<ReturnType<typeof sendPart>>;
      try {
        const state = input.recapPart?.(index, chunk);
        if (state?.receipt) {
          const cmid = localMessageId(state.receipt);
          if (
            !cmid ||
            input.signal?.aborted ||
            input.isCurrent?.() === false ||
            input.beforeSend?.() === false
          )
            return { kind: 'unknown', confirmedParts };
          sent = { cmid, text: chunk };
        } else if (state) {
          const replayUntil =
            state.attemptedAt === null ? undefined : state.attemptedAt + vkReplayWindowMs;
          sent = await sendPart(peer, chunk, expectedParent, {
            ...input,
            sendId: state.sendId,
            ...(replayUntil === undefined ? {} : { replayUntil }),
            beforeSend() {
              if (
                (replayUntil !== undefined && Date.now() >= replayUntil) ||
                input.beforeSend?.() === false
              )
                return false;
              state.attempted();
              return true;
            },
          });
          state.received(String(sent.cmid));
        } else
          sent = await sendPart(
            peer,
            chunk,
            expectedParent,
            input,
            invitation,
            (!!input.mention || !!input.massReminder) && index === 0,
            index,
          );
      } catch (error) {
        const denied =
          error instanceof VkRequestCancelled ||
          (error instanceof VkApiError && error.code !== undefined && rejected.has(error.code));
        return { kind: denied ? 'failed' : 'unknown', confirmedParts };
      }
      const { cmid, text } = sent;
      if (confirmedIds.has(cmid)) return { kind: 'unknown', confirmedParts };
      input.receivedId?.(String(cmid));
      const observed = await lookupConfirmed(peer, cmid, input);
      if (!observed || observed.author !== -groupId) return { kind: 'unknown', confirmedParts };
      const linked =
        expectedParent !== undefined &&
        observed.reply?.conversation_message_id === expectedParent.cmid &&
        observed.reply.from_id === expectedParent.author &&
        observed.reply.date === expectedParent.date;
      const expectedLink = expectedParent === undefined ? observed.reply === undefined : linked;
      if (
        (invitation ||
          input.recapPart ||
          input.replyAuthor ||
          input.mention ||
          input.massReminder) &&
        (!text || observed.text !== text || !expectedLink)
      )
        return { kind: 'unknown', confirmedParts };
      if (input.kind === 'notice' && !linked) return { kind: 'unknown', confirmedParts };
      const part: PublishedPart = {
        messageId: String(cmid),
        userId: `vk:${observed.author}`,
        authorName: '',
        text: observed.text,
        timestamp: observed.date * 1000,
        ...(linked ? { replyToMessageId: String(expectedParent.cmid) } : {}),
      };
      const last =
        input.kind === 'answer' &&
        index === chunks.length - 1 &&
        observed.text === text &&
        expectedLink;
      if (input.recapPart) await input.confirmPart(part, last ? true : undefined, index);
      else if (last) await input.confirmPart(part, true);
      else await input.confirmPart(part);
      confirmedIds.add(cmid);
      if (observed.text !== text || !expectedLink)
        return { kind: 'unknown', confirmedParts: confirmedIds.size };
    }
    return { kind: 'delivered', confirmedParts: confirmedIds.size };
  }

  return Object.freeze({
    async confirmService(
      chatId: OutgoingMessage['chatId'],
      text: string,
      receipt: string,
      notBefore: number,
      guard: VkRequestGuard,
      reply?: { messageId: string; author: PublishedPart['userId'] },
    ) {
      const peer = vkLocalId(chatId);
      const cmid = localMessageId(receipt);
      if (peer === undefined || cmid === undefined) return false;
      const row = await lookupConfirmed(peer, cmid, guard);
      return (
        row?.author === -groupId &&
        row.text === text &&
        (reply
          ? row.reply?.conversation_message_id === localMessageId(reply.messageId) &&
            'vk:' + row.reply?.from_id === reply.author
          : row.reply === undefined) &&
        row.date >= Math.floor(notBefore / 1000)
      );
    },
    async canReply(
      chatId: VkSendRequest['chatId'],
      sourceId: string | undefined,
      guard: VkRequestGuard,
      author?: PublishedPart['userId'],
      digest?: string,
    ): Promise<boolean> {
      const peer = vkLocalId(chatId);
      const cmid = localMessageId(sourceId);
      if (peer === undefined || cmid === undefined) return false;
      try {
        const parent = await lookup(peer, cmid, guard);
        return (
          !!parent &&
          (!author || author === 'vk:' + parent.author) &&
          (!digest ||
            digest ===
              createHash('sha256')
                .update(vkAddressedText(parent.text, groupId).withoutMention.trim())
                .digest('hex'))
        );
      } catch {
        return false;
      }
    },
    send(input: VkSendRequest) {
      return send(input);
    },
    sendInvitation(input: VkInvitationRequest) {
      return send({ ...input, kind: 'service', text: '' }, input);
    },
    async invitationReceipt(
      chatId: VkSendRequest['chatId'],
      receipt: string,
      guard: VkRequestGuard,
    ) {
      const peer = vkLocalId(chatId);
      const cmid = localMessageId(receipt);
      if (peer === undefined || !isVkGroupChat(peer) || cmid === undefined) return null;
      const row = await lookupConfirmed(peer, cmid, guard);
      return row?.author === -groupId && row.reply === undefined
        ? {
            messageId: receipt,
            userId: `vk:${row.author}` as const,
            authorName: '',
            text: row.text,
            timestamp: row.date * 1000,
          }
        : null;
    },
    async sendTyping(chatId: VkSendRequest['chatId'], guard: VkRequestGuard): Promise<void> {
      const peer = vkLocalId(chatId);
      if (peer === undefined) throw new VkRequestCancelled();
      const response = await request(
        'messages.setActivity',
        { peer_id: peer, type: 'typing', group_id: groupId },
        guard,
      );
      if (response !== 1) throw new VkApiError(undefined);
    },
  });
}
