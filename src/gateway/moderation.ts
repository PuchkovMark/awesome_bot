import type { Database } from 'better-sqlite3';
import { isVkGroupChat, vkCmid, vkRecord } from '../channels/vk/normalize';
import { VkApiError, type VkApi } from '../channels/vk/api';
import type { GatewayPeer } from '../channels/vk/gateway-protocol';
import type { ModerationStatus } from '../contracts/moderation';
import type { Access } from './availability';
import { actionHash } from './action-delivery';

export async function moderate(
  db: Database,
  api: Pick<VkApi, 'request'>,
  access: Pick<Access, 'check'>,
  client: Pick<GatewayPeer, 'call'>,
  data: unknown,
  signal: AbortSignal,
): Promise<ModerationStatus> {
  const r = vkRecord(data),
    a = vkRecord(r?.action);
  if (
    !r ||
    Object.keys(r).length !== 4 ||
    !a ||
    typeof r.target !== 'number' ||
    !Number.isSafeInteger(r.target) ||
    !isVkGroupChat(r.target) ||
    typeof r.generation !== 'number' ||
    !Number.isSafeInteger(r.generation) ||
    r.generation < 1 ||
    typeof r.verify !== 'string' ||
    r.verify.length !== 36
  )
    return 'rejected';
  const { target, generation, verify } = r;
  if (
    typeof a.id !== 'string' ||
    !/^[a-z0-9_-]{8,150}$/iu.test(a.id) ||
    typeof a.user !== 'string' ||
    !/^vk:[1-9]\d{0,9}$/.test(a.user)
  )
    return 'rejected';
  const user = Number(a.user.slice(3));
  const kick = a.kind === 'kick';
  const check = a.kind === 'check';
  if (
    user >= 2000000000 ||
    (!kick && !check && a.kind !== 'delete') ||
    Object.keys(a).length !== (check ? 3 : kick ? 4 : 5)
  )
    return 'rejected';
  const cmid =
    typeof a.messageId === 'string' && /^[1-9]\d*$/.test(a.messageId)
      ? vkCmid(Number(a.messageId))
      : undefined;
  if (kick && (!Number.isSafeInteger(a.joinedAt) || Number(a.joinedAt) < 1)) return 'rejected';
  if (!kick && !check && (!cmid || !Number.isSafeInteger(a.timestamp))) return 'rejected';
  const isCurrent = () => {
    const row = access.check(target);
    return !signal.aborted && row?.generation === generation && !!row.verified && !!row.allowed;
  };
  const allow = async () =>
    isCurrent() &&
    (await client.call('authorize-action', { target, generation, verify }, 3000, signal)) ===
      true &&
    isCurrent();
  const guard = { signal, isCurrent, allow };
  const key = actionHash(JSON.stringify(['moderation', target, generation, a.id]));
  const fingerprint = actionHash(JSON.stringify([a.kind, user, cmid, a.timestamp, a.joinedAt]));
  function receipt(): ModerationStatus | undefined {
    const row = db.prepare('SELECT fingerprint,state FROM gateway_actions WHERE key=?').get(key) as
      { fingerprint: string; state: 'confirmed' | 'rejected' | 'pending' } | undefined;
    if (row)
      return row.fingerprint !== fingerprint
        ? 'rejected'
        : row.state === 'pending'
          ? 'unknown'
          : row.state;
  }
  async function membership() {
    const page = vkRecord(
      await api.request(
        'messages.getConversationMembers',
        { peer_id: target, member_ids: String(user) },
        guard,
      ),
    );
    if (!Array.isArray(page?.items) || page.items.length > 1) return;
    if (page.items.length === 0) return null;
    const item = vkRecord(page.items[0]);
    return item?.member_id === user ? item : undefined;
  }
  let started = false;
  function finish(status: ModerationStatus) {
    if (started && status !== 'unknown')
      db.prepare("UPDATE gateway_actions SET state=? WHERE key=? AND state='pending'").run(
        status,
        key,
      );
    return status;
  }
  try {
    if (!(await allow())) return 'rejected';
    const saved = receipt();
    if (saved) return saved;
    const chat = vkRecord(
      await api.request('messages.getConversationsById', { peer_ids: String(target) }, guard),
    );
    const row =
      Array.isArray(chat?.items) && chat.items.length === 1 ? vkRecord(chat.items[0]) : undefined;
    const settings = vkRecord(row?.chat_settings);
    if (!isCurrent() || vkRecord(row?.peer)?.id !== target || settings?.state !== 'in')
      return 'rejected';
    if (kick) {
      const m = await membership();
      if (
        !m ||
        m.is_owner === true ||
        m.can_kick !== true ||
        Number(m.join_date) * 1000 !== a.joinedAt
      )
        return 'rejected';
    } else {
      if (vkRecord(settings.acl)?.can_moderate !== true) return 'rejected';
      if (check) return (await allow()) ? 'confirmed' : 'rejected';
      const messages = vkRecord(
        await api.request(
          'messages.getByConversationMessageId',
          { peer_id: target, conversation_message_ids: Number(cmid) },
          guard,
        ),
      );
      const message =
        Array.isArray(messages?.items) && messages.items.length === 1
          ? vkRecord(messages.items[0])
          : undefined;
      if (
        !message ||
        message.peer_id !== target ||
        message.conversation_message_id !== cmid ||
        message.from_id !== user ||
        Number(message.date) * 1000 !== a.timestamp ||
        message.deleted ||
        message.action
      )
        return 'rejected';
    }
    if (!(await allow())) return 'rejected';
    const previous = receipt();
    if (previous) return previous;
    db.prepare(
      `INSERT INTO gateway_actions(key,fingerprint,peer,generation,epoch,role,purpose,kind,target,revision,state,stamp,content,attachments)
 VALUES(?,?,?,?,'','bot','moderation',?,NULL,1,'pending',?,'','')`,
    ).run(key, fingerprint, target, generation, a.kind, Date.now());
    started = true;
    if (kick) {
      const result = await api.request(
        'messages.removeChatUser',
        { chat_id: target - 2000000000, member_id: user },
        guard,
      );
      if (result !== 1 || !isCurrent()) return 'unknown';
      return finish((await membership()) === null && isCurrent() ? 'confirmed' : 'unknown');
    }
    const deleted = await api.request(
      'messages.delete',
      { peer_id: target, cmids: Number(cmid), delete_for_all: 1 },
      guard,
    );
    const item = Array.isArray(deleted) && deleted.length === 1 ? vkRecord(deleted[0]) : undefined;
    if (!isCurrent() || item?.peer_id !== target || item.conversation_message_id !== cmid)
      return 'unknown';
    return finish(
      item.response === 1 && !item.error
        ? 'confirmed'
        : item.response === 0
          ? 'rejected'
          : 'unknown',
    );
  } catch (error) {
    return finish(
      !started || (error instanceof VkApiError && error.code !== undefined)
        ? 'rejected'
        : 'unknown',
    );
  }
}
