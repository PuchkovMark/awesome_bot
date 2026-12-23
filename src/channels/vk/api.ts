import { uploadVkDocument, type DocumentUploadFailure } from './document-upload';
import type { DocumentOutput } from '../../contracts/message-document';
import { API, APIRequest, Upload } from 'vk-io';
import type { HumanMember, HumanMembership, KnownBoolean } from '../../contracts/index';
import { isVkGroupChat, parseVkAttachments, vkId, vkRecord } from './normalize';
import type { VkEnrichment, VkIncoming } from './normalize';
import {
  createVkRateLimiter,
  VkRequestCancelled,
  waitForVkRead,
  waitForVkRetry,
} from './rate-limit';
import type { VkRequestGuard } from './rate-limit';

type ApiMethod =
  | 'groups.getLongPollServer'
  | 'users.get'
  | 'docs.getMessagesUploadServer'
  | 'docs.save'
  | 'messages.getConversationMembers'
  | 'messages.getByConversationMessageId'
  | 'messages.getHistory'
  | 'messages.getConversationsById'
  | 'messages.send'
  | 'messages.edit'
  | 'messages.sendReaction'
  | 'messages.deleteReaction'
  | 'messages.getMessagesReactions'
  | 'messages.pin'
  | 'messages.removeChatUser'
  | 'messages.delete'
  | 'messages.markAsRead'
  | 'messages.setActivity'
  | 'messages.isMessagesFromGroupAllowed';

type ApiParameters = Record<string, string | number>;

export type VkApiCall = (
  method: ApiMethod,
  parameters: ApiParameters,
  guard?: VkRequestGuard,
) => Promise<unknown>;
type VkApiAttempt = (method: ApiMethod, parameters: ApiParameters) => Promise<unknown>;

export interface VkLongPollServer {
  readonly server: string;
  readonly key: string;
  readonly ts: string;
}

export class VkApiError extends Error {
  readonly code: number | undefined;
  constructor(code: number | undefined) {
    super(code === undefined ? 'VK API request failed' : `VK API error ${code}`);
    this.name = 'VkApiError';
    this.code = code;
  }
}

export function vkErrorCode(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

const limitedCalls = new WeakSet<VkApiCall>();

export function createVkApiCall(attempt: VkApiAttempt, limit = createVkRateLimiter()): VkApiCall {
  const call: VkApiCall = (method, parameters, guard) => {
    const { beforeSend, ...checks } = guard ?? {};
    return limit(
      async () => {
        let body: Record<string, unknown> | undefined;
        try {
          body = vkRecord(await attempt(method, parameters));
        } catch {
          throw new VkApiError(undefined);
        }
        if (body && Object.hasOwn(body, 'response')) {
          if (body.error !== undefined || body.response === undefined)
            throw new VkApiError(undefined);
          return body.response;
        }
        throw new VkApiError(vkErrorCode(vkRecord(body?.error)?.error_code));
      },
      method === 'messages.send' && beforeSend ? { ...checks, beforeSend } : checks,
    );
  };
  limitedCalls.add(call);
  return call;
}

export function vkReadRetryable(error: unknown): boolean {
  return (
    error instanceof VkApiError &&
    (error.code === undefined || error.code === 6 || error.code === 10)
  );
}

async function readWithRetry(
  call: VkApiCall,
  method: ApiMethod,
  parameters: ApiParameters,
  guard?: VkRequestGuard,
): Promise<unknown> {
  for (let retry = 0; ; retry++) {
    try {
      return await (guard ? call(method, parameters, guard) : call(method, parameters));
    } catch (error) {
      if (guard?.signal?.aborted || retry >= 2 || !vkReadRetryable(error)) throw error;
      await waitForVkRetry(retry, guard?.signal);
    }
  }
}

export async function readVkHumanMembership(
  call: VkApiCall,
  peer: number,
  guard: VkRequestGuard,
  detailed = false,
): Promise<HumanMembership> {
  const incomplete = { complete: false } as const;
  if (!isVkGroupChat(peer)) return incomplete;
  const count = 1000;
  const seen = new Set<number>();
  const members: HumanMember[] = [];
  let total: number | undefined;
  try {
    for (let offset = 0; ;) {
      if (guard.signal?.aborted || guard.isCurrent?.() === false) return incomplete;
      const page = vkRecord(
        await call('messages.getConversationMembers', { peer_id: peer, count, offset }, guard),
      );
      if (guard.signal?.aborted || guard.isCurrent?.() === false) return incomplete;
      if (
        typeof page?.count !== 'number' ||
        !Number.isSafeInteger(page.count) ||
        page.count < 0 ||
        (total !== undefined && total !== page.count) ||
        !Array.isArray(page.items) ||
        page.items.length > count
      )
        return incomplete;
      total = page.count;
      if (offset + page.items.length > total) return incomplete;
      for (const entry of page.items) {
        const row = vkRecord(entry);
        const member = vkId(row?.member_id);
        if (member === undefined || seen.has(member)) return incomplete;
        seen.add(member);
        if (member < 0) continue;
        const role =
          row?.is_owner === true || row?.is_admin === true
            ? 'admin'
            : row?.is_admin === false
              ? 'member'
              : 'unknown';
        members.push({
          userId: `vk:${member}`,
          role,
          ...(detailed && {
            creator: row?.is_owner === true,
            kickable: row?.can_kick === true,
            ...(Number.isSafeInteger(row?.join_date) && {
              joinedAt: Number(row?.join_date) * 1000,
            }),
          }),
        });
      }
      offset += page.items.length;
      if (offset === total) return { complete: true, people: members.length, members };
      if (page.items.length === 0) return incomplete;
    }
  } catch {
    return incomplete;
  }
}

export function vkCursor(value: unknown): string | undefined {
  if (typeof value === 'string' && /^\d{1,32}$/u.test(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  return undefined;
}

function personalProfiles(call: VkApiCall) {
  const ttl = 5 * 60_000;
  const cache = new Map<number, { name: string; expires: number }>();
  const pending = new Map<number, Promise<string | undefined>>();
  const requested = new Map<number, (name: string | undefined) => void>();

  async function fetchNames(batch: readonly [number, (name: string | undefined) => void][]) {
    const names = new Map<number, string>();
    try {
      const response = await call('users.get', { user_ids: batch.map(([id]) => id).join(',') });
      if (Array.isArray(response)) {
        for (const item of response) {
          const person = vkRecord(item);
          if (
            !person ||
            typeof person.id !== 'number' ||
            person.id <= 0 ||
            person.deactivated != null
          )
            continue;
          const name = [person.first_name, person.last_name]
            .filter((part): part is string => typeof part === 'string')
            .map((part) => part.trim())
            .filter(Boolean)
            .join(' ');
          names.set(person.id, name);
        }
      }
    } catch {
      // Недоступный профиль оставляет признаки автора неизвестными.
    }
    for (const [id, resolve] of batch) {
      const name = names.get(id);
      if (name !== undefined) {
        if (cache.size >= 2048) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(id, { name, expires: Date.now() + ttl });
      }
      pending.delete(id);
      resolve(name);
    }
  }

  function flush() {
    const batch = [...requested];
    requested.clear();
    for (let offset = 0; offset < batch.length; offset += 100) {
      const part = batch.slice(offset, offset + 100);
      fetchNames(part).catch(() => {
        for (const [id, resolve] of part) {
          if (pending.has(id)) {
            pending.delete(id);
            resolve(undefined);
          }
        }
      });
    }
  }

  return function nameFor(id: number): Promise<string | undefined> {
    if (id <= 0) return Promise.resolve(undefined);
    const entry = cache.get(id);
    if (entry && entry.expires > Date.now()) return Promise.resolve(entry.name);
    cache.delete(id);
    const existing = pending.get(id);
    if (existing) return existing;
    if (requested.size === 0) queueMicrotask(flush);
    const result = new Promise<string | undefined>((resolve) => {
      requested.set(id, resolve);
    });
    pending.set(id, result);
    return result;
  };
}

async function adminFor(call: VkApiCall, message: VkIncoming): Promise<KnownBoolean> {
  if (!isVkGroupChat(message.peerId)) return 'unknown';
  try {
    const response = vkRecord(
      await call('messages.getConversationMembers', {
        peer_id: message.peerId,
        member_ids: String(message.authorId),
      }),
    );
    if (Array.isArray(response?.items)) {
      const member = response.items
        .map(vkRecord)
        .find((row) => row?.member_id === message.authorId);
      if (typeof member?.is_admin === 'boolean') return member.is_admin;
    }
  } catch {
    // Отказ доступа и отсутствие строки не подтверждают роль.
  }
  return 'unknown';
}

async function verifyReply(
  call: VkApiCall,
  message: VkIncoming,
): Promise<VkEnrichment['verifiedReply']> {
  const reply = message.reply;
  if (!reply) return undefined;
  try {
    const response = vkRecord(
      await call('messages.getByConversationMessageId', {
        peer_id: message.peerId,
        conversation_message_ids: `${message.cmid},${reply.cmid}`,
      }),
    );
    if (!Array.isArray(response?.items)) return undefined;
    const local = response.items.map(vkRecord).filter((row) => row?.peer_id === message.peerId);
    const current = local.find((row) => row?.conversation_message_id === message.cmid);
    const parent = local.find((row) => row?.conversation_message_id === reply.cmid);
    const embedded = vkRecord(current?.reply_message);
    const selected = parent ?? embedded;
    const authorId = vkId(selected?.from_id);
    if (
      authorId === undefined ||
      selected?.deleted ||
      selected?.is_deleted ||
      current?.from_id !== message.authorId ||
      current.date !== message.timestamp / 1000 ||
      embedded?.conversation_message_id !== reply.cmid ||
      typeof selected?.date !== 'number' ||
      !Number.isSafeInteger(selected.date) ||
      selected.date < 0 ||
      selected.date > current.date ||
      embedded.date !== selected.date ||
      (embedded.peer_id != null && embedded.peer_id !== message.peerId) ||
      (reply.date !== undefined && reply.date !== selected.date * 1000) ||
      (reply.authorId !== undefined && reply.authorId !== authorId) ||
      (embedded.from_id != null && embedded.from_id !== authorId)
    )
      return undefined;
    const hasPhoto =
      parseVkAttachments(selected.attachments).some(({ kind }) => kind === 'photo') ||
      (!parent && reply.hasPhoto === true);
    const hasDocument =
      parseVkAttachments(selected.attachments).some(({ kind }) => kind === 'doc') ||
      (!parent && reply.hasDocument === true);
    // Сверенная копия ссылки у вопроса позволяет сообщить об ошибке.
    // Для цитаты и команд требуется само доступное родительское сообщение.
    if (
      !parent &&
      ((!hasPhoto && !hasDocument) || reply.authorId === undefined || reply.date === undefined)
    )
      return undefined;
    return {
      cmid: reply.cmid,
      authorId,
      ...(typeof parent?.text === 'string' ? { text: parent.text } : {}),
      ...(hasPhoto ? { hasPhoto: true } : {}),
      ...(hasDocument ? { hasDocument: true } : {}),
      ...(parent &&
        parseVkAttachments(parent.attachments).some(
          (item) => item.voiceTranscript !== undefined,
        ) && { hasVoice: true as const }),
      ...(!parent && hasPhoto && { unavailablePhoto: true }),
      ...(!parent && hasDocument && { unavailableDocument: true }),
    };
  } catch {
    return undefined;
  }
}

export function createVkApi(groupId: number, call: VkApiCall, signal?: AbortSignal) {
  const read: VkApiCall = (method, parameters, guard) => {
    const requestSignal =
      signal && guard?.signal ? AbortSignal.any([signal, guard.signal]) : (signal ?? guard?.signal);
    return readWithRetry(
      call,
      method,
      parameters,
      requestSignal ? { ...guard, signal: requestSignal } : guard,
    );
  };
  const nameFor = personalProfiles((method, parameters) =>
    waitForVkRead(read(method, parameters), signal),
  );
  return Object.freeze({
    request: (async (method, parameters, guard) => {
      if (method === 'messages.send' && guard?.beforeSend && !limitedCalls.has(call)) {
        if (
          (guard.allow && !(await guard.allow())) ||
          guard.signal?.aborted ||
          guard.isCurrent?.() === false ||
          !guard.beforeSend()
        ) {
          throw new VkRequestCancelled();
        }
      }
      return call(method, parameters, guard);
    }) satisfies VkApiCall,
    async getUserName(id: number): Promise<string | null> {
      return (await nameFor(id)) ?? null;
    },
    async getLongPollServer(requestSignal?: AbortSignal): Promise<VkLongPollServer> {
      let response: Record<string, unknown> | undefined;
      try {
        response = vkRecord(
          await read(
            'groups.getLongPollServer',
            { group_id: groupId },
            requestSignal ? { signal: requestSignal } : undefined,
          ),
        );
      } catch (error) {
        throw new VkApiError(vkErrorCode(vkRecord(error)?.code));
      }
      const ts = vkCursor(response?.ts);
      if (
        !ts ||
        typeof response?.server !== 'string' ||
        !response.server ||
        typeof response.key !== 'string' ||
        !response.key
      ) {
        throw new VkApiError(undefined);
      }
      return { server: response.server, key: response.key, ts };
    },
    async enrich(message: VkIncoming, guard?: VkRequestGuard): Promise<VkEnrichment> {
      const readInScope: VkApiCall = (method, parameters) => read(method, parameters, guard);
      const [name, isAdmin, verifiedReply] = await Promise.all([
        nameFor(message.authorId),
        adminFor(readInScope, message),
        verifyReply(readInScope, message),
      ]);
      return {
        ...(name === undefined ? {} : { authorName: name }),
        isBot: message.authorId < 0 ? true : name === undefined ? 'unknown' : false,
        isAdmin,
        ...(verifiedReply ? { verifiedReply } : {}),
      };
    },
  });
}

export type VkApi = ReturnType<typeof createVkApi> & {
  uploadReplyPhoto?: (
    peer: number,
    photo: import('../../contracts/presentation-image').PresentationImage,
  ) => Promise<string>;
  uploadDocument?: (
    peer: number,
    file: DocumentOutput,
    guard?: Pick<VkRequestGuard, 'signal' | 'isCurrent' | 'allow'>,
  ) => Promise<string>;
  uploadBridgeDocument?: (
    peer: number,
    file: { name: string; bytes: Uint8Array; mediaType: string },
  ) => Promise<string>;
  uploadPrivateDocument?: (peer: number, data: Buffer) => Promise<string>;
};
export type VkInboundApi = Pick<VkApi, 'getLongPollServer' | 'enrich'>;

export function createVkSdkApi(
  groupId: number,
  token: string,
  signal?: AbortSignal,
  onUploadFailure?: (failure: DocumentUploadFailure) => void,
): VkApi {
  const sdk = new API({ token, apiBaseUrl: 'https://api.vk.ru/method', apiVersion: '5.199' });
  const client = createVkApi(
    groupId,
    createVkApiCall((method, params) => new APIRequest({ api: sdk, method, params }).make()),
    signal,
  );
  const upload = new Upload({ api: sdk });
  async function uploadFile(peer: number, name: string, bytes: Uint8Array, mediaType: string) {
    const file = await upload.messageDocument({
      peer_id: peer,
      title: name,
      source: { value: Buffer.from(bytes), filename: name, contentType: mediaType },
    });
    return file.toString();
  }
  return {
    ...client,
    async uploadReplyPhoto(peer, photo) {
      const results = await upload.messagePhoto({
        peer_id: peer,
        source: {
          value: Buffer.from(photo.base64, 'base64'),
          filename: photo.mediaType === 'image/png' ? 'image.png' : 'image.jpg',
          contentType: photo.mediaType,
        },
      });
      return results.toString();
    },
    uploadDocument: (peer, file, guard) =>
      uploadVkDocument(
        client.request,
        peer,
        file,
        signal && guard?.signal
          ? AbortSignal.any([signal, guard.signal])
          : (guard?.signal ?? signal),
        fetch,
        onUploadFailure,
        guard?.isCurrent,
        guard?.allow,
      ),
    uploadBridgeDocument: (peer, file) => uploadFile(peer, file.name, file.bytes, file.mediaType),
    async uploadPrivateDocument(peer, data) {
      const doc = await upload.messageDocument({
        peer_id: peer,
        title: 'Мои данные',
        source: { value: data, filename: 'my-data.json', contentType: 'application/json' },
      });
      return doc.toString();
    },
  };
}
