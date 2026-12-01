import type {
  RecordingAudio,
  VoiceMessagePort,
  VoiceSource,
  VoiceAccessGuard,
} from '../../contracts/voice-message';
import { maxRecordingBytes, maxRecordingSeconds } from '../../speech/openai';
import type { VkApi } from './api';
import { attachmentReference, parseVkIncoming, vkCmid, vkRecord } from './normalize';
import { vkLocalId } from './outbound';
import { waitForVkRead } from './rate-limit';

function mediaUrl(value: unknown, upload = false): URL | undefined {
  if (typeof value !== 'string') return;
  const url = URL.parse(value);
  const domains = [
    'userapi.com',
    'vkuseraudio.net',
    'vkuser.net',
    'vkuserphoto.ru',
    'vkuseraudio.ru',
  ];
  if (upload) domains.push('vk.com', 'vk.ru');
  if (
    url?.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    domains.some((domain) => url.hostname.endsWith('.' + domain))
  )
    return url;
}

function matchSource(items: readonly unknown[], peer: number, source: VoiceSource) {
  const matches = items
    .map(vkRecord)
    .filter(
      (row) => row?.peer_id === peer && row.conversation_message_id === Number(source.messageId),
    );
  const row = matches.length === 1 ? matches[0] : undefined;
  if (
    !row ||
    row.from_id !== vkLocalId(source.userId) ||
    row.date !== source.timestamp / 1000 ||
    row.action != null ||
    [row.is_deleted, row.deleted].some((flag) => flag != null && flag !== 0 && flag !== false)
  )
    return;
  return row;
}

function isCurrent(guard: VoiceAccessGuard) {
  return !guard.signal.aborted && guard.isCurrent();
}

async function download(
  fetch: typeof globalThis.fetch,
  url: URL,
  type: RecordingAudio['type'],
  durationSeconds: number,
  signal: AbortSignal,
): Promise<RecordingAudio | null> {
  const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit' });
  const reader = response.body?.getReader();
  if (!reader) return null;
  try {
    if (
      !response.ok ||
      response.redirected ||
      Number(response.headers.get('content-length')) > maxRecordingBytes
    )
      return null;
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > maxRecordingBytes || signal.aborted) return null;
      parts.push(chunk.value);
    }
    const bytes = Buffer.concat(parts, size);
    const valid =
      type === 'audio/ogg'
        ? bytes.subarray(0, 4).toString('ascii') === 'OggS'
        : bytes.subarray(0, 3).toString('ascii') === 'ID3' ||
          (bytes.length > 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0);
    return valid ? { bytes, type, durationSeconds } : null;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export function vkVoiceMessage(
  api: Pick<VkApi, 'request'>,
  groupId: number,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): VoiceMessagePort {
  async function lookup(peer: number, ids: readonly string[], guard: VoiceAccessGuard) {
    if (!isCurrent(guard) || !ids.every((id) => vkCmid(Number(id)) && String(Number(id)) === id))
      return [];
    const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(2500)]);
    const result = vkRecord(
      await waitForVkRead(
        api.request(
          'messages.getByConversationMessageId',
          {
            peer_id: peer,
            conversation_message_ids: ids.join(','),
          },
          { ...guard, signal },
        ),
        signal,
      ),
    );
    return isCurrent(guard) && Array.isArray(result?.items) ? result.items : [];
  }

  return {
    async check(chatId, question, selected, guard) {
      const peer = vkLocalId(chatId);
      if (!peer) return 'question_unavailable';
      try {
        const items = await lookup(
          peer,
          selected ? [question.messageId, selected.messageId] : [question.messageId],
          guard,
        );
        const message = matchSource(items, peer, question);
        if (!message) return 'question_unavailable';
        if (!selected) return 'current';
        const parent = matchSource(items, peer, selected);
        const reply = vkRecord(message.reply_message);
        const normalized =
          parent &&
          parseVkIncoming(
            {
              type: 'message_new',
              group_id: groupId,
              object: { message: parent },
            },
            groupId,
          );
        const sameWords =
          parent?.text === selected.text ||
          (normalized?.kind === 'message' && normalized.message.text === selected.text);
        return parent &&
          sameWords &&
          reply &&
          reply.conversation_message_id === parent.conversation_message_id &&
          (reply.from_id == null || reply.from_id === parent.from_id) &&
          reply.date === parent.date &&
          (reply.peer_id == null || reply.peer_id === peer)
          ? 'current'
          : 'source_unavailable';
      } catch {
        return 'question_unavailable';
      }
    },
    async download(chatId, question, recording, guard) {
      const peer = vkLocalId(chatId);
      if (!peer) return null;
      try {
        const items = await lookup(peer, [question.messageId], guard);
        const message = matchSource(items, peer, question);
        if (!Array.isArray(message?.attachments)) return null;
        const matches = message.attachments
          .map(vkRecord)
          .filter((item) => item?.type === 'audio_message')
          .map((item) => vkRecord(item?.audio_message))
          .filter(
            (audio) =>
              recording.reference === undefined ||
              attachmentReference(audio) === recording.reference,
          );
        const audio = matches.length === 1 ? matches[0] : undefined;
        const durationSeconds = audio?.duration;
        if (
          typeof durationSeconds !== 'number' ||
          !Number.isFinite(durationSeconds) ||
          durationSeconds <= 0 ||
          durationSeconds > maxRecordingSeconds
        )
          return null;
        const lifetime = AbortSignal.any([guard.signal, AbortSignal.timeout(5000)]);
        for (const [link, type] of [
          ['link_ogg', 'audio/ogg'],
          ['link_mp3', 'audio/mpeg'],
        ] as const) {
          const url = mediaUrl(audio?.[link]);
          if (!url || lifetime.aborted || !isCurrent(guard)) continue;
          const signal = AbortSignal.any([lifetime, AbortSignal.timeout(2800)]);
          const loaded = await download(fetch, url, type, durationSeconds, signal).catch(
            () => null,
          );
          if (loaded && isCurrent(guard)) return loaded;
        }
      } catch {
        // Ошибка VK обрабатывается единым техническим исходом.
      }
      return null;
    },
    async upload(chatId, wave, guard) {
      const peer = vkLocalId(chatId);
      if (!peer || !wave.length || wave.length > maxRecordingBytes || !isCurrent(guard))
        return null;
      const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(8000)]);
      try {
        const server = vkRecord(
          await waitForVkRead(
            api.request(
              'docs.getMessagesUploadServer',
              {
                peer_id: peer,
                type: 'audio_message',
              },
              { ...guard, signal },
            ),
            signal,
          ),
        );
        const url = mediaUrl(server?.upload_url, true);
        if (!url || signal.aborted || !isCurrent(guard)) return null;
        const form = new FormData();
        form.set('file', new Blob([Uint8Array.from(wave)], { type: 'audio/wav' }), 'voice.wav');
        const response = await fetch(url, {
          method: 'POST',
          body: form,
          credentials: 'omit',
          redirect: 'error',
          signal,
        });
        if (!response.ok || response.redirected || !isCurrent(guard)) return null;
        const received = vkRecord(await response.json());
        const file = received?.file;
        if (typeof file !== 'string' || !file || file.length > 16384 || !isCurrent(guard))
          return null;
        const saved = vkRecord(
          await waitForVkRead(api.request('docs.save', { file }, { ...guard, signal }), signal),
        );
        const audio = vkRecord(saved?.audio_message);
        const reference = attachmentReference(audio);
        if (
          saved?.type !== 'audio_message' ||
          !reference ||
          !mediaUrl(audio?.link_ogg ?? audio?.link_mp3) ||
          !isCurrent(guard)
        )
          return null;
        return reference;
      } catch {
        return null;
      }
    },
  };
}
