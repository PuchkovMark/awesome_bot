import type { AttachmentDetailsLookup } from '../../contracts/events';
import type { VkApi } from './api';
import { matchingVkMessage } from './message-photo';
import { parseVkAttachments, vkCmid, vkRecord } from './normalize';
import { vkLocalId } from './outbound';
import { waitForVkRead } from './rate-limit';

/** Только поля сообщения, видимые сообществу сейчас, без загрузки страницы, видео или звука. */
export function vkAttachmentDetails(api: Pick<VkApi, 'request'>): AttachmentDetailsLookup {
  return async (chat, question, source, guard) => {
    const peer = vkLocalId(chat);
    const ids = [...new Set([question.messageId, source.messageId])];
    const signal = AbortSignal.any([guard.signal, AbortSignal.timeout(900)]);
    const current = () => !signal.aborted && guard.isCurrent();
    if (!peer || !ids.every((id) => vkCmid(Number(id)) && String(Number(id)) === id) || !current())
      return;
    try {
      const data = vkRecord(
        await waitForVkRead(
          api.request(
            'messages.getByConversationMessageId',
            { peer_id: peer, conversation_message_ids: ids.join(',') },
            { signal, isCurrent: current },
          ),
          signal,
        ),
      );
      if (!current() || !Array.isArray(data?.items)) return;
      const row = matchingVkMessage(data.items, peer, question);
      const selected = ids.length === 1 ? row : matchingVkMessage(data.items, peer, source);
      if (
        !row ||
        !selected ||
        row.update_time != null ||
        selected.update_time != null ||
        !Array.isArray(selected.attachments) ||
        selected.attachments.length !== source.attachmentCount
      )
        return;
      if (ids.length === 2) {
        const reply = vkRecord(row.reply_message);
        if (
          !reply ||
          reply.conversation_message_id !== selected.conversation_message_id ||
          reply.date !== selected.date ||
          (reply.from_id != null && reply.from_id !== selected.from_id) ||
          (reply.peer_id != null && reply.peer_id !== peer)
        )
          return;
      }
      return parseVkAttachments(selected.attachments).flatMap(({ kind, details }, index) =>
        ['photo', 'doc', 'audio_message'].includes(kind)
          ? []
          : [
              {
                position: index + 1,
                kind,
                ...(details ?? {
                  state: kind === 'unknown' ? ('unsupported' as const) : ('metadata' as const),
                }),
              },
            ],
      );
    } catch {
      return;
    }
  };
}
