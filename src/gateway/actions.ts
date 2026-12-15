import { createHash } from 'node:crypto';
import type { ActionCapability, ActionResult, ChatAction } from '../contracts/actions';
import type { VkApi } from '../channels/vk/api';
import { VkRequestCancelled, type VkRequestGuard } from '../channels/vk/rate-limit';
import { isVkGroupChat, vkCmid, vkRecord } from '../channels/vk/normalize';
import type { GatewayPeer } from '../channels/vk/gateway-protocol';
import type { Access } from './availability';

function hash(text: string) {
  return createHash('sha256').update(text).digest('hex');
}
function check(value: unknown): asserts value {
  if (!value) throw new VkRequestCancelled();
}
function exact(
  row: Record<string, unknown> | undefined,
  fields: string[],
): asserts row is Record<string, unknown> {
  check(row && Object.keys(row).every((key) => fields.includes(key)));
}
function cmid(value: unknown) {
  return typeof value === 'string' && String(Number(value)) === value && vkCmid(Number(value));
}
function actor(value: unknown) {
  const user =
    typeof value === 'string' && /^vk:[1-9]\d*$/u.test(value) && vkCmid(Number(value.slice(3)));
  check(user && !isVkGroupChat(user));
  return user;
}

async function message(api: VkApi, target: number, id: string, guard: VkRequestGuard) {
  check(cmid(id));
  const page = vkRecord(
    await api.request(
      'messages.getByConversationMessageId',
      { peer_id: target, conversation_message_ids: id },
      guard,
    ),
  );
  const entry =
    Array.isArray(page?.items) && page.items.length === 1 ? vkRecord(page.items[0]) : undefined;
  check(
    guard.isCurrent?.() &&
      entry?.peer_id === target &&
      entry.conversation_message_id === Number(id) &&
      !entry.deleted &&
      !entry.is_deleted &&
      !entry.is_expired &&
      typeof entry.text === 'string',
  );
  return entry;
}
async function inspect(
  api: VkApi,
  target: number,
  action: ChatAction,
  guard: VkRequestGuard,
): Promise<ActionResult> {
  const user = action.userId !== undefined && actor(action.userId);
  if (action.target !== undefined) check(cmid(action.target));
  const result = vkRecord(
    await api.request('messages.getConversationsById', { peer_ids: String(target) }, guard),
  );
  const row =
    Array.isArray(result?.items) && result.items.length === 1
      ? vkRecord(result.items[0])
      : undefined;
  const settings = vkRecord(row?.chat_settings);
  check(guard.isCurrent?.() && vkRecord(row?.peer)?.id === target && settings?.state === 'in');
  const canPin =
    vkRecord(row?.can_write)?.allowed === true && vkRecord(settings.acl)?.can_change_pin === true;
  const active = vkRecord(settings.pinned_message);
  const count = settings.pinned_messages_count;
  const pinned =
    count === 0 && !active
      ? null
      : count === 1 &&
          vkCmid(active?.conversation_message_id) &&
          (active?.peer_id === undefined || active.peer_id === target)
        ? String(active?.conversation_message_id)
        : undefined;
  let admin: boolean | undefined;
  if (user) {
    const members = vkRecord(
      await api.request(
        'messages.getConversationMembers',
        { peer_id: target, member_ids: String(user) },
        guard,
      ),
    );
    check(guard.isCurrent?.() && Array.isArray(members?.items));
    const member = members.items.map(vkRecord).find((m) => m?.member_id === user);
    admin = member?.is_admin === true || member?.is_owner === true;
  }
  const targetHash =
    action.target && hash(String((await message(api, target, action.target, guard)).text));
  const previousHash =
    pinned &&
    (pinned === action.target
      ? targetHash
      : hash(String((await message(api, target, pinned, guard)).text)));
  return {
    status: 'confirmed',
    canPin,
    ...(targetHash && { targetHash }),
    ...(previousHash && { previousHash }),
    ...(pinned !== undefined && { pinned }),
    ...(admin !== undefined && { admin }),
  };
}

export async function performAction(
  api: VkApi,
  access: Access,
  client: GatewayPeer,
  extensions: readonly ActionCapability[],
  data: unknown,
  signal: AbortSignal,
): Promise<ActionResult> {
  const request = vkRecord(data);
  exact(request, ['target', 'generation', 'verify', 'action']);
  const { target, generation, verify } = request;
  check(
    typeof target === 'number' &&
      vkCmid(target) &&
      isVkGroupChat(target) &&
      typeof generation === 'number' &&
      Number.isSafeInteger(generation) &&
      typeof verify === 'string' &&
      verify.length === 36,
  );
  const raw = vkRecord(request.action);
  check(
    raw &&
      typeof raw.id === 'string' &&
      raw.id.length > 0 &&
      raw.id.length <= 200 &&
      ['poll', 'card', 'pin', 'reply'].includes(String(raw.purpose)),
  );
  const action = raw as unknown as ChatAction;
  const isCurrent = () => {
    const scope = access.check(target);
    return (
      !signal.aborted && scope?.generation === generation && !!scope?.verified && !!scope.allowed
    );
  };
  const guard = {
    signal,
    isCurrent,
    allow: async () =>
      isCurrent() &&
      (await client.call('authorize-action', { target, generation, verify }, 3000, signal)) ===
        true &&
      isCurrent(),
  };
  check(isCurrent());
  if (action.kind === 'inspect' && action.purpose === 'pin' && extensions.includes('pin')) {
    exact(raw, ['id', 'kind', 'purpose', 'target', 'userId']);
    return inspect(api, target, action, guard);
  }
  throw new VkRequestCancelled();
}
