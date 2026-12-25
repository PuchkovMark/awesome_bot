import type {
  Attachment,
  ChatId,
  IncomingMessage,
  KnownBoolean,
  MembershipEvent,
} from '../../contracts/index';
import { usableTranscript, type VoiceTranscript } from '../../contracts/voice-message';
import type { AttachmentDetails } from '../../contracts/events';

const chatPeerStart = 2_000_000_000;
const attachmentKinds = new Set([
  'audio',
  'audio_message',
  'call',
  'doc',
  'gift',
  'graffiti',
  'link',
  'market',
  'market_album',
  'photo',
  'poll',
  'sticker',
  'story',
  'video',
  'wall',
  'wall_reply',
]);
const membershipActions = new Set([
  'chat_invite_user',
  'chat_invite_user_by_link',
  'chat_invite_user_by_message_request',
  'chat_kick_user',
]);

export interface VkReply {
  readonly cmid: number;
  readonly authorId: number | undefined;
  readonly date: number | undefined;
  readonly text?: string;
  readonly hasPhoto?: true;
  readonly hasDocument?: true;
}

export interface VkIncoming {
  readonly peerId: number;
  readonly authorId: number;
  readonly cmid: number;
  readonly timestamp: number;
  readonly updatedAt?: number;
  /** Только после решения маршрута привязанной лички. Из события VK не читается. */
  readonly ownerRouted?: true;
  readonly text: string;
  readonly literalText?: string;
  readonly payload?: string;
  readonly inlineKeyboard?: boolean;
  readonly isMentioned: boolean;
  readonly soleBotMention?: boolean;
  readonly hasOtherAddress?: boolean;
  readonly hasReply?: boolean;
  readonly hasForwarded?: boolean;
  readonly forwardedSources?: NonNullable<IncomingMessage['forwardedSources']>;
  readonly attachments: readonly Attachment[];
  readonly reply: VkReply | undefined;
}

type ParseResult =
  | { readonly kind: 'message'; readonly message: VkIncoming }
  | {
      readonly kind: 'membership';
      readonly chatId: ChatId;
      readonly event: MembershipEvent | undefined;
      readonly affectsConnection: boolean;
      readonly signalKey: string | undefined;
    }
  | { readonly kind: 'ignored' | 'invalid' };

export interface VkEnrichment {
  readonly authorName?: string;
  readonly isAdmin?: KnownBoolean;
  readonly isBot?: KnownBoolean;
  readonly verifiedReply?: Pick<VkReply, 'cmid' | 'authorId'> & {
    readonly text?: string;
    readonly hasPhoto?: true;
    readonly hasDocument?: true;
    readonly hasVoice?: true;
    readonly unavailablePhoto?: true;
    readonly unavailableDocument?: true;
  };
}

export function vkRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function vkId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value !== 0
    ? value
    : undefined;
}

export function vkCmid(value: unknown): number | undefined {
  const id = vkId(value);
  return id !== undefined && id > 0 ? id : undefined;
}

function toTimestamp(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    Number.isSafeInteger(value * 1000)
    ? value * 1000
    : undefined;
}

export function isVkGroupChat(peerId: number): boolean {
  return peerId >= chatPeerStart;
}

export function vkChatKind(chatId: string) {
  if (!chatId.startsWith('vk:')) return;
  const id = vkId(Number(chatId.slice(3)));
  if (id === undefined || id < 0 || chatId !== `vk:${id}`) return;
  return isVkGroupChat(id) ? 'group' : 'private';
}

export function isVkGroupChatId(chatId: string): boolean {
  return vkChatKind(chatId) === 'group';
}

export function vkChatId(peerId: number): `vk:${number}` {
  return `vk:${peerId}`;
}

export function vkMentionCommand(literal: string, groupId: number): string | undefined {
  const leading = /^\s*\[(?:club|public)(\d+)\|[^[\]\r\n]+\]\s*,?\s*(\/[\s\S]*)$/u.exec(literal);
  return leading && Number(leading[1]) === groupId ? leading[2] : undefined;
}

function parseReply(value: unknown): VkReply | undefined {
  const row = vkRecord(value);
  const cmid = vkCmid(row?.conversation_message_id);
  if (!row || !cmid) return undefined;
  return {
    cmid,
    authorId: vkId(row.from_id),
    date: toTimestamp(row.date),
    ...(typeof row.text === 'string' ? { text: row.text } : {}),
    ...(parseVkAttachments(row.attachments).some(({ kind }) => kind === 'photo')
      ? { hasPhoto: true }
      : {}),
    ...(parseVkAttachments(row.attachments).some(({ kind }) => kind === 'doc')
      ? { hasDocument: true }
      : {}),
  };
}

export function vkPhotoReference(value: unknown): string | undefined {
  return attachmentReference(vkRecord(value));
}

export function attachmentReference(row: Record<string, unknown> | undefined): string | undefined {
  const owner = vkId(row?.owner_id);
  const id = vkCmid(row?.id);
  return owner !== undefined && id !== undefined ? `${owner}:${id}` : undefined;
}

export function documentName(doc: Record<string, unknown> | undefined) {
  const title = typeof doc?.title === 'string' ? doc.title : 'документ';
  const extension = typeof doc?.ext === 'string' && /^[a-z\d]{1,8}$/i.test(doc.ext) ? doc.ext : '';
  return (
    Array.from(title.slice(0, 200), (char) =>
      char < ' ' || char === '\x7f' || char === '/' || char === '\\' ? ' ' : char,
    ).join('') +
    (extension && !title.toLowerCase().endsWith('.' + extension.toLowerCase())
      ? '.' + extension.toLowerCase()
      : '')
  );
}

export function vkVoiceTranscript(audio: Record<string, unknown> | undefined): VoiceTranscript {
  const state = audio?.transcript_state;
  if (
    (typeof audio?.transcript_error === 'number' && audio.transcript_error !== 0) ||
    state === 'error' ||
    state === 'failed'
  )
    return { state: 'error' };
  if (state !== undefined && state !== 'done') {
    return typeof state === 'string' &&
      ['pending', 'processing', 'in_progress', 'requested', 'waiting'].includes(state)
      ? { state: 'pending' }
      : { state: 'absent' };
  }
  if (typeof audio?.transcript === 'string') {
    const text = usableTranscript(audio.transcript);
    return text ? { state: 'ready', text } : { state: 'empty' };
  }
  return state === 'done' ? { state: 'empty' } : { state: 'absent' };
}

export function vkAttachmentDenied(item: Record<string, unknown>) {
  return (
    [
      'is_deleted',
      'deleted',
      'is_private',
      'is_closed',
      'is_hidden',
      'is_expired',
      'no_access',
      'friends_only',
      'access_denied',
    ].some((key) => item[key] != null && item[key] !== false && item[key] !== 0) ||
    ['can_view', 'can_see', 'can_access'].some(
      (key) => item[key] != null && item[key] !== true && item[key] !== 1,
    )
  );
}

// У сообщения и его вложения разные права. Не переходим по ссылкам и не раскрываем
// вложенные объекты (в том числе владельцев, ключи, копии репостов и адреса файлов).
function attachmentDetails(kind: string, value: unknown): AttachmentDetails | undefined {
  if (['photo', 'doc', 'audio_message', 'unknown'].includes(kind)) return;
  const item = vkRecord(value);
  if (!item) return;
  if (vkAttachmentDenied(item)) return { state: 'unavailable' };

  let partial = false;
  const excerpt = (input: unknown, limit = 160) => {
    if (typeof input !== 'string') return;
    const value = input.trim();
    if (!value) return;
    const clean = value
      .slice(0, limit + 64)
      .replace(
        /(?:https?:\/\/|www\.|vk\.(?:com|ru)\/|access_(?:key|token)\s*[=:]\s*|\b(?:id|club|public)(?=\d))\S+/giu,
        '…',
      )
      .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
      .trim();
    if (clean !== value || clean.length > limit) partial = true;
    return clean && clean !== '…' ? Array.from(clean).slice(0, limit).join('') : undefined;
  };
  const title = ['audio', 'video', 'link', 'market', 'market_album'].includes(kind)
    ? excerpt(item.title)
    : undefined;
  const description = ['link', 'video', 'market'].includes(kind)
    ? excerpt(item.description, 384)
    : undefined;
  const text = ['wall', 'wall_reply'].includes(kind) ? excerpt(item.text, 768) : undefined;
  const artist = kind === 'audio' ? excerpt(item.artist) : undefined;
  const question = kind === 'poll' ? excerpt(item.question, 256) : undefined;
  const answers = kind === 'poll' && Array.isArray(item.answers) ? item.answers : [];
  const options = answers.slice(0, 10).flatMap((answer) => {
    const option = excerpt(vkRecord(answer)?.text, 96);
    return option ? [option] : [];
  });
  if (options.length !== answers.length) partial = true;
  const durationSeconds = ['audio', 'video', 'call'].includes(kind)
    ? vkCmid(item.duration)
    : undefined;
  const round = kind === 'video' && item.type === 'video_message';
  const preview = kind === 'video' && Array.isArray(item.image) && item.image.length > 0;
  const readable = text || question || options.length || (kind === 'market' && description);
  if (!readable && !title && !description && !artist && !durationSeconds && !round && !preview)
    return;
  return {
    state: readable ? (partial ? 'partial' : 'text') : 'metadata',
    ...(title && { title }),
    ...(description && { description }),
    ...(text && { text }),
    ...(artist && { artist }),
    ...(question && { question }),
    ...(options.length && { options }),
    ...(durationSeconds && { durationSeconds }),
    ...(round && { round: true }),
    ...(preview && { preview: true }),
  };
}

export function parseVkAttachments(value: unknown): readonly Attachment[] {
  if (!Array.isArray(value)) return [];
  return value.map((attachment) => {
    const row = vkRecord(attachment);
    const type = row?.type;
    const audio = type === 'audio_message' ? vkRecord(row?.audio_message) : undefined;
    const doc = type === 'doc' ? vkRecord(row?.doc) : undefined;
    const name =
      doc && typeof doc.title === 'string' && doc.title.trim() && !/[:/\\\p{Cc}]/u.test(doc.title)
        ? documentName(doc).trim()
        : undefined;
    const reference =
      type === 'photo'
        ? vkPhotoReference(row?.photo)
        : type === 'doc'
          ? attachmentReference(doc)
          : type === 'video'
            ? attachmentReference(vkRecord(row?.video))
            : attachmentReference(audio);
    const kind = typeof type === 'string' && attachmentKinds.has(type) ? type : 'unknown';
    const details = attachmentDetails(kind, row?.[kind]);
    return {
      kind,
      ...(details && { details }),
      ...(reference === undefined ? {} : { reference }),
      ...(name && { name }),
      ...(type === 'audio_message' ? { voiceTranscript: vkVoiceTranscript(audio) } : {}),
      ...(typeof audio?.duration === 'number' &&
        audio.duration > 0 &&
        Number.isFinite(audio.duration) && { voiceDurationSeconds: audio.duration }),
    };
  });
}

function membershipChange(
  type: string,
  actor: number | undefined,
  subject: number | undefined,
): MembershipEvent['change'] {
  switch (type) {
    case 'chat_invite_user':
      return 'invited';
    case 'chat_invite_user_by_link':
      return 'joined';
    case 'chat_kick_user':
      if (actor === undefined || subject === undefined) return 'unknown';
      return actor === subject ? 'left' : 'removed';
    default:
      return 'unknown';
  }
}

function parseMembership(
  row: Record<string, unknown>,
  action: Record<string, unknown>,
  type: string,
  peerId: number,
  groupId: number,
  platformEventId: unknown,
): ParseResult {
  const actor = vkId(row.from_id);
  const subject =
    vkId(action.member_id) ?? (type === 'chat_invite_user_by_link' ? actor : undefined);
  const affectsConnection = subject === -groupId;
  const timestamp = toTimestamp(row.date);
  if (timestamp === undefined && !affectsConnection) return { kind: 'invalid' };

  const chatId = vkChatId(peerId);
  const cmid = vkCmid(row.conversation_message_id);
  const eventId =
    typeof platformEventId === 'string' && platformEventId.trim()
      ? platformEventId
      : cmid?.toString();
  return {
    kind: 'membership',
    chatId,
    affectsConnection,
    // Локальный номер идентифицирует служебное сообщение в пределах беседы.
    signalKey: cmid === undefined ? undefined : String(cmid),
    event:
      timestamp === undefined
        ? undefined
        : {
            kind: 'membership',
            chatId,
            timestamp,
            ...(eventId === undefined ? {} : { eventId }),
            subjectId: subject === undefined ? null : `vk:${subject}`,
            actorId: actor === undefined ? null : `vk:${actor}`,
            change: membershipChange(type, actor, subject),
          },
  };
}

export function parseVkIncoming(update: unknown, groupId: number): ParseResult {
  const event = vkRecord(update);
  if (!event || typeof event.type !== 'string') return { kind: 'invalid' };
  if (event.type !== 'message_new' || event.group_id !== groupId) return { kind: 'ignored' };
  const object = vkRecord(event.object);
  const row = vkRecord(object?.message);
  if (!row) return { kind: 'invalid' };
  const peerId = vkId(row.peer_id);
  const action = vkRecord(row.action);
  if (action && typeof action.type === 'string' && membershipActions.has(action.type)) {
    if (peerId === undefined) return { kind: 'invalid' };
    if (isVkGroupChat(peerId))
      return parseMembership(row, action, action.type, peerId, groupId, event.event_id);
  }
  if (row.out === 1 || row.out === true || row.action != null) return { kind: 'ignored' };

  const authorId = vkId(row.from_id);
  const cmid = vkCmid(row.conversation_message_id);
  const timestamp = toTimestamp(row.date);
  if (
    !peerId ||
    !authorId ||
    !cmid ||
    timestamp === undefined ||
    typeof row.text !== 'string' ||
    (row.out !== undefined && row.out !== 0 && row.out !== false)
  )
    return { kind: 'invalid' };

  const { recipients, withoutMention, isMentioned } = vkAddressedText(row.text, groupId);
  const quotedPeer = vkRecord(row.reply_message)?.peer_id;
  const reply =
    !isVkGroupChat(peerId) && quotedPeer != null && quotedPeer !== peerId
      ? undefined
      : parseReply(row.reply_message);
  const forwarded = row.fwd_messages;
  const hasForwarded = forwarded != null && (!Array.isArray(forwarded) || forwarded.length > 0);
  const forwardedSources =
    isVkGroupChat(peerId) && Array.isArray(forwarded) && forwarded.length
      ? forwarded.slice(0, 100).map((value) => {
          const source = vkRecord(value);
          const original = vkCmid(source?.conversation_message_id),
            author = vkId(source?.from_id),
            at = toTimestamp(source?.date);
          if (
            source?.peer_id !== peerId ||
            !original ||
            original >= cmid ||
            !author ||
            at === undefined ||
            at > timestamp
          )
            return null;
          return { messageId: String(original), userId: vkChatId(author), timestamp: at };
        })
      : undefined;
  if (forwardedSources && Array.isArray(forwarded) && forwarded.length > 100)
    forwardedSources.push(null);
  const client = vkRecord(object?.client_info);
  const inlineKeyboard = client?.inline_keyboard ?? client?.keyboard;
  return {
    kind: 'message',
    message: {
      peerId,
      authorId,
      cmid,
      timestamp,
      ...(typeof row.update_time === 'number' &&
        row.update_time > 0 && { updatedAt: row.update_time }),
      ...(typeof row.payload === 'string' && row.payload.length <= 255
        ? { payload: row.payload }
        : {}),
      ...(inlineKeyboard === false || inlineKeyboard === 0 ? { inlineKeyboard: false } : {}),
      isMentioned,
      soleBotMention: isMentioned && recipients.size === 1,
      ...(recipients.size > Number(isMentioned) ? { hasOtherAddress: true } : {}),
      ...(row.reply_message !== undefined ? { hasReply: true } : {}),
      ...(hasForwarded ? { hasForwarded: true } : {}),
      ...(forwardedSources && { forwardedSources }),
      // За первой строкой может идти дословный блок для файла.
      text: isMentioned
        ? withoutMention.includes('\n')
          ? withoutMention.trimStart()
          : withoutMention.trim()
        : row.text,
      ...(isMentioned ? { literalText: row.text } : {}),
      attachments: parseVkAttachments(row.attachments),
      reply: reply && reply.cmid < cmid ? reply : undefined,
    },
  };
}

export function normalizeVkIncoming(
  message: VkIncoming,
  groupId: number,
  enrichment: VkEnrichment = {},
): IncomingMessage {
  const selection =
    enrichment.verifiedReply?.cmid === message.reply?.cmid ? enrichment.verifiedReply : undefined;
  const reply =
    selection?.unavailablePhoto || selection?.unavailableDocument ? undefined : selection;
  const botQuote = reply ?? message.reply;
  return {
    kind: 'message',
    chatId: vkChatId(message.peerId),
    userId: `vk:${message.authorId}`,
    authorName: enrichment.authorName ?? '',
    isGroupChat: isVkGroupChat(message.peerId),
    isAdmin: enrichment.isAdmin ?? 'unknown',
    isBot: enrichment.isBot ?? (message.authorId < 0 ? true : 'unknown'),
    text: message.text,
    ...(message.ownerRouted && { assistantSelected: true as const }),
    ...(message.literalText === undefined ? {} : { literalText: message.literalText }),
    messageId: String(message.cmid),
    ...(reply
      ? { replyToMessageId: String(reply.cmid) }
      : message.reply
        ? { unverifiedReplyToMessageId: String(message.reply.cmid) }
        : {}),
    ...(reply?.authorId === undefined ? {} : { replyAuthorId: vkChatId(reply.authorId) }),
    ...(selection?.hasPhoto ? { replyHasPhoto: true } : {}),
    ...(selection?.hasDocument ? { replyHasDocument: true } : {}),
    ...(selection?.hasVoice ? { replyHasVoice: true } : {}),
    isReplyToBot: reply?.authorId === -groupId,
    ...(botQuote?.authorId === -groupId && botQuote.text !== undefined
      ? { botReplyText: botQuote.text }
      : {}),
    ...(message.hasReply || message.reply
      ? {
          replyAddress:
            reply?.authorId === undefined
              ? 'unknown'
              : reply.authorId === -groupId
                ? 'bot'
                : 'other',
        }
      : {}),
    isMentioned: message.isMentioned,
    ...(message.soleBotMention === undefined ? {} : { soleBotMention: message.soleBotMention }),
    ...(message.hasOtherAddress ? { hasOtherAddress: true } : {}),
    ...(message.hasForwarded ? { hasForwarded: true } : {}),
    ...(message.forwardedSources && { forwardedSources: message.forwardedSources }),
    timestamp: message.timestamp,
    attachments: message.attachments,
  };
}

export function vkAddressedText(text: string, groupId: number) {
  const recipients = new Set<number>();
  const firstText = text.search(/\S/u);
  // Для slash-команды адресацию отдельно проверяет vkMentionCommand по исходному тексту.
  const withoutMention = text.replace(
    /\[(id|club|public)([0-9]+)\|[^[\]\r\n]+\]([^\S\r\n]*,(?!\s*\/))?/gu,
    (match: string, type: string, id: string, comma: string | undefined, offset: number) => {
      const recipient = vkId(Number(id) * (type === 'id' ? 1 : -1));
      if (recipient === undefined) return match;
      recipients.add(recipient);
      if (recipient !== -groupId) return match;
      return offset === firstText ? '' : (comma ?? '');
    },
  );
  const isMentioned = recipients.has(-groupId);

  return { recipients, withoutMention, isMentioned };
}
