import type {
  RecapCandidate,
  RecapVerification,
  VerifyRecapMessages,
} from '../../contracts/recap-recovery';
import type { ChatId } from '../../contracts/index';
import type { VkApi } from './api';
import { isVkGroupChat, parseVkIncoming, vkChatId, vkCmid, vkId, vkRecord } from './normalize';
import { vkLocalId } from './outbound';

function verify(
  candidate: RecapCandidate,
  matches: readonly Record<string, unknown>[],
  groupId: number,
): RecapVerification {
  const id = candidate.id;
  if (!matches.length) return { id, outcome: 'missing' };
  const [row] = matches;
  if (
    matches.length !== 1 ||
    !row ||
    vkId(row.from_id) === undefined ||
    candidate.authorId !== `vk:${row.from_id}` ||
    typeof row.date !== 'number' ||
    row.date * 1000 !== candidate.timestamp ||
    row.action != null
  )
    return { id, outcome: 'mismatch' };
  if (row.deleted === 1 || row.is_deleted === 1 || row.deleted === true || row.is_deleted === true)
    return { id, outcome: 'deleted' };
  if ([row.deleted, row.is_deleted].some((flag) => flag != null && flag !== 0 && flag !== false))
    return { id, outcome: 'mismatch' };
  if (typeof row.text !== 'string') return { id, outcome: 'mismatch' };
  let text = row.text;
  if (candidate.role === 'assistant') {
    if (row.from_id !== -groupId) return { id, outcome: 'mismatch' };
  } else {
    const parsed = parseVkIncoming(
      { type: 'message_new', group_id: groupId, object: { message: row } },
      groupId,
    );
    if (parsed.kind !== 'message') return { id, outcome: 'mismatch' };
    if (
      candidate.recordings?.some(({ position, reference }) => {
        const file = parsed.message.attachments[position];
        return !reference || !file?.voiceTranscript || file.reference !== reference;
      })
    )
      return { id, outcome: 'mismatch' };
    text = parsed.message.text;
  }
  if (text === candidate.text) return { id, outcome: 'confirmed', editedText: null };
  // Не заменяем текст журнала исходными параметрами команды или неподтверждённой правкой.
  if (
    typeof row.update_time !== 'number' ||
    !Number.isSafeInteger(row.update_time) ||
    row.update_time < row.date ||
    text.trimStart().startsWith('/')
  )
    return { id, outcome: 'mismatch' };
  return { id, outcome: 'confirmed', editedText: text };
}

export function vkRecapVerifier(
  api: Pick<VkApi, 'request'>,
  groupId: number,
  signal: AbortSignal,
  canWrite: (chat: ChatId, current: () => boolean) => Promise<boolean>,
): VerifyRecapMessages {
  return async (chat, candidates, current) => {
    const peer = vkLocalId(chat);
    if (
      !peer ||
      !isVkGroupChat(peer) ||
      !current() ||
      !(await canWrite(chat, current)) ||
      !current()
    )
      throw new Error('recap_access_unavailable');
    const numbers = candidates
      .map((row) => row.platformId)
      .filter((id) => vkCmid(Number(id)) !== undefined && String(Number(id)) === id);
    const byId = new Map<string, Record<string, unknown>[]>();
    if (numbers.length) {
      const response = vkRecord(
        await api.request(
          'messages.getByConversationMessageId',
          { peer_id: peer, conversation_message_ids: numbers.join(',') },
          { signal, isCurrent: current },
        ),
      );
      if (!current() || !Array.isArray(response?.items)) throw new Error('recap_read_unavailable');
      for (const entry of response.items) {
        const row = vkRecord(entry);
        if (row?.peer_id !== peer || vkCmid(row.conversation_message_id) === undefined) continue;
        const key = String(row.conversation_message_id);
        const matches = byId.get(key) ?? [];
        matches.push(row);
        byId.set(key, matches);
      }
    }
    return candidates.map((candidate) =>
      verify(candidate, byId.get(candidate.platformId) ?? [], groupId),
    );
  };
}

export function vkRecapChange(update: unknown, groupId: number) {
  const event = vkRecord(update);
  if (
    event?.group_id !== groupId ||
    (event.type !== 'message_edit' && event.type !== 'message_delete')
  )
    return;
  const object = vkRecord(event.object);
  const row = vkRecord(object?.message) ?? object;
  const peer = vkId(row?.peer_id),
    cmid = vkCmid(row?.conversation_message_id);
  if (peer && isVkGroupChat(peer) && cmid)
    return {
      chat: vkChatId(peer),
      platformId: String(cmid),
      deleted: event.type === 'message_delete',
    };
}
