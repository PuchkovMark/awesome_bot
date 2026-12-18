import { vkReplayWindowMs } from './outbound';
import { penekPrefix, signedParts } from './outbound-text';
import type { OwnerPart } from '../../storage/owner-vk-routing';
import { ownerVersion } from './owner-recipient';
import { createVkApi, VkApiError, vkErrorCode, type VkApi } from './api';
import { VkRequestCancelled, waitForVkRead } from './rate-limit';
import {
  isVkGroupChat,
  parseVkIncoming,
  vkChatId,
  vkCmid,
  vkRecord,
  type VkIncoming,
} from './normalize';
import { vkMessagePhoto } from './message-photo';
import { vkMessageDocument } from './message-document';
import { vkVoiceMessage } from './voice-message';
import {
  bridgeCodePattern,
  type BridgeRoute,
  type PrivateBridgeStore,
} from '../../storage/vk-private-bridge';

export interface BridgeFile {
  name: string;
  data: string;
  type: string;
}
export interface BridgeReply {
  text: string;
  files: BridgeFile[];
}
export const bridgeByteLimit = 16 * 1024 * 1024;
export function parseBridgeReply(value: unknown): BridgeReply | undefined {
  const r = vkRecord(value);
  if (
    !r ||
    Object.keys(r).length !== 2 ||
    typeof r.text !== 'string' ||
    Buffer.byteLength(r.text) > 64000 ||
    !Array.isArray(r.files) ||
    r.files.length > 10
  )
    return;
  const files: BridgeFile[] = [];
  let bytes = 0;
  for (const item of r.files) {
    const f = vkRecord(item);
    if (
      !f ||
      Object.keys(f).length !== 3 ||
      typeof f.name !== 'string' ||
      !f.name.length ||
      f.name.length > 160 ||
      Array.from(f.name).some((c) => c < ' ' || '/\\'.includes(c)) ||
      typeof f.type !== 'string' ||
      !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/u.test(f.type) ||
      typeof f.data !== 'string' ||
      !f.data.length ||
      f.data.length > 11_184_812 ||
      !/^[a-zA-Z0-9+/]+={0,2}$/u.test(f.data)
    )
      return;
    const decoded = Buffer.from(f.data, 'base64');
    if (decoded.length > 8 * 1024 * 1024 || decoded.toString('base64') !== f.data) return;
    bytes += decoded.length;
    if (bytes > bridgeByteLimit) return;
    files.push({ name: f.name, type: f.type, data: f.data });
  }
  if (!r.text.trim() && !files.length) return;
  return { text: r.text, files };
}
// Общий токен позволяет читать всю личку. Инструментам Пенька выдаём только
// доступные им источники, даже при повторном чтении по локальному номеру VK.
export function penekVkApi(api: VkApi, store: PrivateBridgeStore, gateway = false): VkApi {
  const request: VkApi['request'] = async (method, parameters, guard) => {
    const result = await api.request(method, parameters, guard);
    if (
      Number(parameters.peer_id) !== store.peer ||
      (method !== 'messages.getByConversationMessageId' && method !== 'messages.getHistory')
    )
      return result;
    const page = vkRecord(result);
    if (!Array.isArray(page?.items)) return { items: [] };
    const items = page.items.flatMap((value) => {
      const row = vkRecord(value),
        id = vkCmid(row?.conversation_message_id);
      if (!row || !id || row.peer_id !== store.peer || !store.visible(id)) return [];
      const quoted = vkRecord(row.reply_message);
      const parent = vkCmid(quoted?.conversation_message_id);
      const route = store.owner.get(id);
      if (gateway && route) {
        if (
          row.deleted ||
          row.is_deleted ||
          route.step !== 'bot' ||
          !store.owner.current(route.epoch)
        )
          return [];
        const parsed = parseVkIncoming(
          { type: 'message_new', group_id: store.community, object: { message: row } },
          store.community,
        );
        if (
          parsed.kind !== 'message' ||
          route.version !== store.owner.digest(route.epoch, ownerVersion(parsed.message))
        )
          return [];
      }
      const visible =
        parent &&
        store.visible(parent) &&
        (!route || route.reply_author === 'bot') &&
        (quoted?.peer_id === undefined || quoted.peer_id === store.peer);
      const epoch = store.link()?.epoch;
      const signed =
        gateway &&
        epoch &&
        row.from_id === -store.community &&
        store.owner.author(epoch, id)?.role === 'bot';
      if (
        guard?.requirePenekPrefix &&
        row.from_id === -store.community &&
        (!signed || typeof row.text !== 'string' || !row.text.startsWith(penekPrefix))
      )
        return [];
      return [
        {
          ...row,
          ...(signed &&
            typeof row.text === 'string' && {
              text: row.text.startsWith(penekPrefix)
                ? row.text.slice(penekPrefix.length)
                : row.text === penekPrefix.trim()
                  ? ''
                  : row.text,
            }),
          reply_message: visible
            ? {
                conversation_message_id: parent,
                peer_id: store.peer,
                from_id: quoted?.from_id,
                date: quoted?.date,
              }
            : undefined,
          fwd_messages: undefined,
        },
      ];
    });
    return { items };
  };
  const scoped = createVkApi(store.community, request);
  return {
    ...api,
    request,
    enrich: (message, guard) =>
      message.peerId === store.peer && store.link()?.boundary
        ? scoped.enrich(message, guard)
        : api.enrich(message, guard),
  };
}
export function vkPrivateMessages(
  api: VkApi,
  group: number,
  peer: number,
  fetches: {
    photoFetch?: typeof fetch;
    documentFetch?: typeof fetch;
    voiceFetch?: typeof fetch;
  } = {},
) {
  const photo = vkMessagePhoto(api, fetches.photoFetch);
  const document = vkMessageDocument(api, fetches.documentFetch);
  const voice = vkVoiceMessage(api, group, fetches.voiceFetch);
  const chatId = vkChatId(peer);
  async function read(cmid: number, guard: { signal: AbortSignal; isCurrent(): boolean }) {
    const result = vkRecord(
      await api.request(
        'messages.getByConversationMessageId',
        { peer_id: peer, conversation_message_ids: String(cmid) },
        guard,
      ),
    );
    if (!Array.isArray(result?.items)) throw Error('vk_unavailable');
    const rows = result.items.filter(
      (row) =>
        row?.peer_id === peer && row.from_id === peer && row.conversation_message_id === cmid,
    );
    if (!guard.isCurrent() || rows.length !== 1) return null;
    const raw = rows[0];
    if (raw.deleted || raw.is_deleted) return null;
    const parsed = parseVkIncoming(
      { type: 'message_new', group_id: group, object: { message: raw } },
      group,
    );
    return parsed.kind === 'message' ? parsed.message : null;
  }
  async function previous(
    sendId: number,
    guard: { signal: AbortSignal; isCurrent(): boolean },
    message?: string,
  ) {
    const history = vkRecord(
      await waitForVkRead(
        api.request('messages.getHistory', { peer_id: peer, count: 200 }, guard),
        guard.signal,
      ),
    );
    if (!Array.isArray(history?.items)) throw Error('delivery_unconfirmed');
    const copies = history.items.filter(
      (m) => m?.peer_id === peer && m.from_id === -group && m.out === 1 && m.random_id === sendId,
    );
    if (
      copies.length > 1 ||
      (copies.length &&
        (copies[0].deleted ||
          copies[0].is_deleted ||
          (message !== undefined && copies[0].text !== message)))
    )
      throw Error('ambiguous_delivery');
    return copies.length === 1 ? vkCmid(copies[0]?.conversation_message_id) : undefined;
  }
  return {
    read,
    async publishOwner(
      epoch: string,
      source: string,
      info: OwnerPart,
      parts: readonly string[],
      store: PrivateBridgeStore,
      guard: { signal: AbortSignal; isCurrent(): boolean },
    ) {
      if (store.peer !== peer || store.community !== group || !store.owner.current(epoch))
        return false;
      const receipt = {
        ...info,
        part_count: parts.length,
        fingerprint: store.owner.digest(epoch, JSON.stringify(parts)),
      };
      for (const [index, message] of parts.entries()) {
        if (!guard.isCurrent()) return false;
        const part = store.owner.reserve(epoch, source, index, receipt);
        if (!part) return false;
        if (part.received) continue;
        let id: number | undefined;
        const first = !part.started_at;
        const started = part.started_at || Date.now();
        if (first) {
          if (!store.owner.start(epoch, part.send_id)) return false;
        } else id = await previous(part.send_id, guard, message);
        // Отсутствие в последних 200 сообщениях не доказывает отказ.
        // Повторять можно лишь тем же ключом внутри проверенного окна VK.
        const valid = () =>
          guard.isCurrent() && Date.now() >= started && Date.now() - started < vkReplayWindowMs;
        for (let attempt = 0; !id && attempt < 2 && valid(); attempt++) {
          try {
            // После выдачи VK дожидаемся квитанции в пределах отдельного
            // срока, даже когда прекращён приём следующих событий.
            const reply = await waitForVkRead(
              api.request(
                'messages.send',
                {
                  peer_ids: String(peer),
                  message,
                  random_id: part.send_id,
                  dont_parse_links: 1,
                  disable_mentions: 1,
                },
                { signal: guard.signal, isCurrent: valid },
              ),
              AbortSignal.timeout(45_000),
            );
            const item = Array.isArray(reply) && reply.length === 1 ? reply[0] : undefined;
            if (
              item?.peer_id === peer &&
              item.error &&
              !item.conversation_message_id &&
              !item.message_id
            )
              throw new VkApiError(vkErrorCode(item.error.error_code));
            if (item?.peer_id === peer && !item.error) id = vkCmid(item.conversation_message_id);
          } catch (error) {
            if (
              first &&
              attempt === 0 &&
              !guard.signal.aborted &&
              (error instanceof VkRequestCancelled ||
                (error instanceof VkApiError &&
                  error.code !== undefined &&
                  [5, 6, 7, 15, 27, 100, 900, 901, 902, 910, 914, 917, 921, 925, 927, 932].includes(
                    error.code,
                  )))
            ) {
              store.owner.rejected(epoch, part.send_id);
              return false;
            }
          }
          if (!id && guard.isCurrent()) id = await previous(part.send_id, guard, message);
        }
        if (!id || !store.owner.confirm(epoch, part.send_id, id)) return false;
      }
      return guard.isCurrent();
    },
    async recoverOwnerResult(
      epoch: string,
      source: string,
      store: PrivateBridgeStore,
      guard: { signal: AbortSignal; isCurrent(): boolean },
    ) {
      const parts = store.owner.parts(epoch, source);
      if (!parts.length || parts.length !== parts[0]?.part_count) return false;
      for (const part of parts) {
        if (!guard.isCurrent() || !part.started_at) return false;
        if (part.received) continue;
        const id = await previous(part.send_id, guard);
        if (!id || !store.owner.confirm(epoch, part.send_id, id)) return false;
      }
      return guard.isCurrent();
    },
    async reconcile(
      row: BridgeRoute,
      count: number,
      store: PrivateBridgeStore,
      guard: { signal: AbortSignal; isCurrent(): boolean },
    ) {
      for (let i = 0; i < count; i++) {
        if (!guard.isCurrent()) return false;
        const part = store.part(row.cmid, i);
        if (part.received) continue;
        if (!part.started_at) return false;
        const receipt = await previous(part.send_id, guard);
        if (!receipt) return false;
        store.delivered(row.cmid, i, receipt);
      }
      return guard.isCurrent();
    },
    async input(
      row: Pick<BridgeRoute, 'cmid' | 'epoch'> & { route: BridgeRoute['route'] | 'codex' },
      store: PrivateBridgeStore,
      guard: { signal: AbortSignal; isCurrent(): boolean },
    ) {
      if (store.peer !== peer || store.community !== group || !store.owner.current(row.epoch))
        throw Error('cancelled');
      if (row.route === 'pair') return { kind: 'pair' } as const;
      const m = await read(row.cmid, guard);
      const route = store.owner.get(row.cmid);
      if (
        !m ||
        !guard.isCurrent() ||
        !store.owner.current(row.epoch) ||
        (route &&
          (route.epoch !== row.epoch ||
            route.step !== row.route ||
            route.version !== store.owner.digest(row.epoch, ownerVersion(m))))
      )
        return { kind: 'missing' } as const;
      const files: BridgeFile[] = [];
      const notes: string[] = [];
      let size = 0;
      const source = {
        messageId: String(m.cmid),
        userId: chatId,
        timestamp: m.timestamp,
        text: m.text,
      };
      for (const [index, a] of m.attachments.entries()) {
        if (!guard.isCurrent()) throw Error('cancelled');
        let file: BridgeFile | undefined;
        const reference = a.reference;
        if (route && !reference && (a.kind === 'doc' || a.kind === 'photo')) {
          notes.push('Вложение ' + (index + 1) + ' не удалось проверить.');
          continue;
        }
        if (size < bridgeByteLimit && a.kind === 'photo') {
          const found = await photo({ chatId }, source, source, reference, guard);
          const image = found.kind === 'found' && (await found.download());
          if (image)
            file = {
              name: 'photo-' + (index + 1) + '.' + image.mediaType.split('/')[1],
              type: image.mediaType,
              data: image.base64,
            };
        } else if (size < bridgeByteLimit && a.kind === 'doc') {
          const found = await document({ chatId }, source, source, reference, guard);
          const doc = found.kind === 'found' && (await found.download());
          if (doc && doc !== 'file_limit')
            file = {
              name: doc.name,
              type: 'application/octet-stream',
              data: Buffer.from(doc.bytes).toString('base64'),
            };
        } else if (a.kind === 'audio_message') {
          if (a.voiceTranscript?.state === 'ready')
            notes.push('Расшифровка голосового: ' + a.voiceTranscript.text);
          const sound =
            size < bridgeByteLimit &&
            (await voice.download(
              chatId,
              source,
              {
                ...(reference && { reference }),
                transcript: a.voiceTranscript ?? { state: 'absent' },
              },
              guard,
            ));
          if (sound)
            file = {
              name: 'voice-' + (index + 1) + (sound.type === 'audio/ogg' ? '.ogg' : '.mp3'),
              type: sound.type,
              data: Buffer.from(sound.bytes).toString('base64'),
            };
        }
        if (file && size + Buffer.byteLength(file.data, 'base64') <= bridgeByteLimit) {
          size += Buffer.byteLength(file.data, 'base64');
          files.push(file);
        } else notes.push('Вложение ' + (index + 1) + ' (' + a.kind + ') недоступно.');
      }
      let text = m.literalText ?? m.text;
      let replyTo: number | undefined;
      let control: { source: number; messageId: number; purpose: string } | undefined;
      if (!guard.isCurrent() || !store.owner.current(row.epoch)) throw Error('cancelled');
      if (
        m.reply?.authorId === -group &&
        route?.target === 'harness' &&
        route.reply_author === 'harness'
      ) {
        const author = store.owner.author(row.epoch, m.reply.cmid);
        if (author?.role === 'harness') {
          const quoted = vkRecord(
            await api.request(
              'messages.getByConversationMessageId',
              {
                peer_id: peer,
                conversation_message_ids: String(m.reply.cmid),
              },
              guard,
            ),
          );
          if (!guard.isCurrent() || !store.owner.current(row.epoch)) throw Error('cancelled');
          const source =
            Array.isArray(quoted?.items) && quoted.items.length === 1
              ? vkRecord(quoted.items[0])
              : undefined;
          if (
            source?.from_id === -group &&
            source.peer_id === peer &&
            source.conversation_message_id === m.reply.cmid &&
            !source.deleted &&
            !source.is_deleted &&
            typeof source.text === 'string' &&
            (!author.fingerprint ||
              author.fingerprint === store.owner.digest(row.epoch, source.text))
          ) {
            replyTo = m.reply.cmid;
            if (
              author.harnessInput &&
              (author.question === 'question' || author.question === 'status')
            ) {
              control = {
                source: author.harnessInput,
                messageId: m.reply.cmid,
                purpose: author.question,
              };
            } else
              text +=
                '\nЦитата ответа на запрос №' +
                author.harnessInput +
                ' в этой личке: ' +
                source.text;
          }
        }
      }
      if (route && m.attachments.length) {
        const latest = await read(row.cmid, guard);
        if (
          !latest ||
          !guard.isCurrent() ||
          !store.owner.current(row.epoch) ||
          store.owner.digest(row.epoch, ownerVersion(latest)) !== route.version
        )
          return { kind: 'missing' } as const;
      }
      return {
        kind: 'message' as const,
        text,
        files,
        notes,
        ...(control && { control }),
        ...(replyTo && { replyTo, replyText: m.literalText ?? m.text }),
        ...(m.hasForwarded || m.payload || m.attachments.length ? { untrustedControl: true } : {}),
        ...(m.hasReply &&
          !control &&
          (route?.question === 'question' || route?.question === 'status') && {
            invalidControl: true,
          }),
      };
    },
    async publish(
      row: BridgeRoute,
      reply: BridgeReply,
      store: PrivateBridgeStore,
      guard: { signal: AbortSignal; isCurrent(): boolean },
    ) {
      if (store.peer !== peer || store.community !== group || !store.owner.current(row.epoch))
        return false;
      const parts = signedParts(reply.text, '[OpenClaw] ');
      for (let i = 0; i < parts.length; i++) {
        if (!guard.isCurrent()) return false;
        const part = store.part(row.cmid, i);
        if (part.received) continue;
        if (part.started_at) {
          const receipt = await previous(part.send_id, guard, parts[i]);
          if (receipt) {
            store.delivered(row.cmid, i, receipt);
            continue;
          }
          if (Date.now() < part.started_at || Date.now() - part.started_at >= vkReplayWindowMs) {
            // Сигнал на сверку незавершённого ответа в живом процессе.
            // Только settle решает, нужно ли отдельное предупреждение.
            if (store.hasResult(row.cmid, row.epoch)) store.expire(row, Date.now());
            else store.uncertain(row.cmid, row.epoch);
            return false;
          }
        }
        const attachments: string[] = [];
        if (i === 0)
          for (const f of reply.files) {
            if (!guard.isCurrent()) return false;
            let ref: string | undefined | null;
            if ((f.type === 'image/jpeg' || f.type === 'image/png') && api.uploadReplyPhoto)
              ref = await api.uploadReplyPhoto(peer, { mediaType: f.type, base64: f.data });
            else if (f.type === 'audio/wav') {
              const audio = await voice.upload(chatId, Buffer.from(f.data, 'base64'), guard);
              if (audio) ref = 'audio_message' + audio.replace(':', '_');
            } else if (api.uploadBridgeDocument)
              ref = await api.uploadBridgeDocument(peer, {
                name: f.name,
                bytes: Buffer.from(f.data, 'base64'),
                mediaType: f.type,
              });
            if (!ref || !/^(?:photo|doc|audio_message)-?\d+_\d+(?:_[a-zA-Z0-9]+)?$/u.test(ref))
              throw Error('attachment_unavailable');
            attachments.push(ref);
          }
        const current = () =>
          guard.isCurrent() &&
          (!part.started_at ||
            (Date.now() >= part.started_at && Date.now() - part.started_at < vkReplayWindowMs));
        if (!current()) return false;
        store.startPart(row.cmid, i);
        const sent = await api.request(
          'messages.send',
          {
            peer_ids: String(peer),
            random_id: part.send_id,
            dont_parse_links: 1,
            disable_mentions: 1,
            message: parts[i]!,
            ...(attachments.length && { attachment: attachments.join(',') }),
          },
          { signal: guard.signal, isCurrent: current },
        );
        const item = Array.isArray(sent) && sent.find((s) => s?.peer_id === peer);
        const id = vkCmid(item?.conversation_message_id);
        if (!id || item.error) throw Error('delivery_unconfirmed');
        store.delivered(row.cmid, i, id);
      }
      return guard.isCurrent();
    },
  };
}
export function routePrivateInput(
  store: PrivateBridgeStore,
  ready: () => boolean,
  m: VkIncoming,
): VkIncoming | 'owner' | undefined {
  const peer = store.peer;
  if (peer <= 0 || isVkGroupChat(peer) || m.peerId !== peer || m.authorId !== peer) {
    if (
      m.authorId === m.peerId &&
      !m.hasForwarded &&
      !m.hasReply &&
      !m.attachments.length &&
      bridgeCodePattern.test((m.literalText ?? m.text).trim())
    )
      return;
    return m;
  }
  const decision = store.decide(
    {
      ...m,
      text: (m.literalText ?? m.text).trim(),
      plain: !m.hasForwarded && !m.hasReply && !m.attachments.length && !m.payload,
    },
    bridgeCodePattern.test((m.literalText ?? m.text).trim()) && ready(),
  );
  if (decision === 'harness') return;
  if (decision === 'owner') return 'owner';
  if (m.reply && store.hidden(m.reply.cmid)) return;
  return m;
}
