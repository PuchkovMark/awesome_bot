import { vkReplayWindowMs } from './outbound';
import { splitVkText } from './outbound-text';
import type { VkApi } from './api';
import { parseVkIncoming, vkChatId, vkCmid, vkRecord, type VkIncoming } from './normalize';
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
    bytes += Buffer.byteLength(f.data, 'base64');
    if (bytes > bridgeByteLimit) return;
    files.push({ name: f.name, type: f.type, data: f.data });
  }
  if (!r.text.trim() && !files.length) return;
  return { text: r.text, files };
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
    const raw = result.items.find(
      (row) =>
        row?.peer_id === peer && row.from_id === peer && row.conversation_message_id === cmid,
    );
    if (!raw) return null;
    const parsed = parseVkIncoming(
      { type: 'message_new', group_id: group, object: { message: raw } },
      group,
    );
    return parsed.kind === 'message' ? parsed.message : null;
  }
  async function previous(sendId: number, guard: { signal: AbortSignal; isCurrent(): boolean }) {
    const history = vkRecord(
      await api.request('messages.getHistory', { peer_id: peer, count: 200 }, guard),
    );
    if (!Array.isArray(history?.items)) throw Error('delivery_unconfirmed');
    const copy = history.items.find(
      (m) => m?.peer_id === peer && m.from_id === -group && m.out === 1 && m.random_id === sendId,
    );
    return vkCmid(copy?.conversation_message_id);
  }
  return {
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
      row: BridgeRoute,
      store: PrivateBridgeStore,
      guard: { signal: AbortSignal; isCurrent(): boolean },
    ) {
      if (row.route === 'pair') return { kind: 'pair' };
      const m = await read(row.cmid, guard);
      if (!m) return { kind: 'missing' };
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
        let file: BridgeFile | undefined;
        const reference = a.reference;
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
      if (
        m.reply &&
        store.receipt(m.reply.cmid)?.route === 'harness' &&
        store.link()?.epoch === row.epoch
      ) {
        const quoted = store.receipt(m.reply.cmid);
        if (
          quoted &&
          quoted.route === 'harness' &&
          quoted.epoch === row.epoch &&
          m.reply.authorId === peer &&
          m.reply.text
        )
          text += '\nЦитата из этой личной сессии: ' + m.reply.text;
      }
      return { kind: 'message', text, files, notes };
    },
    async publish(
      row: BridgeRoute,
      reply: BridgeReply,
      store: PrivateBridgeStore,
      guard: { signal: AbortSignal; isCurrent(): boolean },
    ) {
      const parts = [...splitVkText(reply.text)];
      if (!parts.length) parts.push('');
      for (let i = 0; i < parts.length; i++) {
        if (!guard.isCurrent()) return false;
        const part = store.part(row.cmid, i);
        if (part.received) continue;
        if (part.started_at && Date.now() - part.started_at >= vkReplayWindowMs) {
          const receipt = await previous(part.send_id, guard);
          if (receipt) {
            store.delivered(row.cmid, i, receipt);
            continue;
          }
          store.uncertain(row.cmid, row.epoch);
          return false;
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
        if (!guard.isCurrent()) return false;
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
          guard,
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
  peer: number,
  ready: boolean,
  m: VkIncoming,
): VkIncoming | undefined {
  if (m.peerId !== peer || m.authorId !== peer) {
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
    ready,
  );
  if (decision === 'harness') return;
  if (m.reply && store.hidden(m.reply.cmid)) return { ...m, reply: undefined, hasReply: false };
  return m;
}
