import type { Database } from 'better-sqlite3';
import {
  actionHash as hash,
  deliverAction,
  matchesPublication,
  publication,
} from './action-delivery';
import { canUseButtons } from './choices';
import { penekPrefix, vkAnswerFits } from '../channels/vk/outbound-text';
import type { PrivateBridgeStore } from '../storage/vk-private-bridge';
import { sourceReferences } from './attachments';
import type { ActionCapability, ActionResult, ChatAction } from '../contracts/actions';
import { VkApiError } from '../channels/vk/api';
import type { VkApi } from '../channels/vk/api';
import { VkRequestCancelled, type VkRequestGuard } from '../channels/vk/rate-limit';
import { isVkGroupChat, vkCmid, vkRecord } from '../channels/vk/normalize';
import type { ActionCatalog, GatewayPeer } from '../channels/vk/gateway-protocol';
import type { Access } from './availability';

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

async function mutate(
  db: Database,
  api: VkApi,
  peer: number,
  generation: number,
  action: ChatAction,
  guard: VkRequestGuard,
  reconcile: boolean,
): Promise<ActionResult> {
  const target = action.target!;
  const pin = action.kind === 'pin';
  const id = hash(JSON.stringify(['bot', peer, generation, '', action.id]));
  const fingerprint = hash(JSON.stringify(action));
  const old = db.prepare('SELECT state,fingerprint FROM gateway_actions WHERE key=?').get(id) as
    { state: string; fingerprint: string } | undefined;
  if (old) {
    check(old.fingerprint === fingerprint);
    if (old.state === 'confirmed') return { status: 'confirmed', messageId: target };
    if (old.state === 'rejected') return { status: 'rejected' };
  } else {
    check(!reconcile);
    if (pin) {
      const state = await inspect(api, peer, action, guard);
      check(
        state.canPin &&
          state.pinned !== undefined &&
          state.pinned === action.previous &&
          state.targetHash === action.targetHash &&
          state.previousHash === action.previousHash &&
          state.pinned !== target,
      );
    } else {
      const actual = await message(api, peer, target, guard);
      if (action.reaction === 0) {
        const own = db
          .prepare(
            `SELECT content FROM gateway_actions WHERE peer=? AND generation=? AND role='bot' AND target=? AND kind='react' AND state='confirmed' ORDER BY rowid DESC LIMIT 1`,
          )
          .pluck()
          .get(peer, generation, Number(target));
        check(vkCmid(actual.reaction_id) && own === hash(String(actual.reaction_id)));
      }
    }
    check((await guard.allow?.()) && guard.isCurrent?.());
    const conflict = db
      .prepare(
        `SELECT 1 FROM gateway_actions WHERE peer=? AND generation=? AND kind=? AND state='pending' AND (kind='pin' OR target=?)`,
      )
      .get(peer, generation, action.kind, Number(target));
    if (conflict) return { status: 'unknown' };
    db.prepare(
      `INSERT INTO gateway_actions(key,fingerprint,peer,generation,epoch,role,purpose,kind,target,revision,state,stamp,content,attachments)
      VALUES(?,?,?,?,'','bot',?,?,?,1,'pending',?,?,?)`,
    ).run(
      id,
      fingerprint,
      peer,
      generation,
      action.purpose,
      action.kind,
      Number(target),
      Date.now(),
      hash(String(action.reaction ?? target)),
      hash(''),
    );
    try {
      if (pin) await api.request('messages.pin', { peer_id: peer, cmid: Number(target) }, guard);
      else if (action.reaction === 0)
        await api.request(
          'messages.deleteReaction',
          { peer_id: peer, cmid: Number(target) },
          guard,
        );
      else
        await api.request(
          'messages.sendReaction',
          { peer_id: peer, cmid: Number(target), reaction_id: action.reaction! },
          guard,
        );
    } catch (error) {
      if (
        error instanceof VkRequestCancelled ||
        (error instanceof VkApiError && error.code && ![6, 10].includes(error.code))
      ) {
        db.prepare(
          "UPDATE gateway_actions SET state='rejected' WHERE key=? AND state='pending'",
        ).run(id);
        return { status: 'rejected' };
      }
    }
  }
  try {
    const confirmed = pin
      ? (await inspect(api, peer, action, guard)).pinned === target
      : (await message(api, peer, target, guard)).reaction_id === action.reaction;
    if (confirmed && guard.isCurrent?.()) {
      db.prepare(
        "UPDATE gateway_actions SET state='confirmed',cmid=? WHERE key=? AND state='pending'",
      ).run(Number(target), id);
      return { status: 'confirmed', messageId: target };
    }
  } catch {
    /* Сверка чтением доступна после восстановления связи. */
  }
  return { status: 'unknown' };
}

export async function performAction(
  db: Database,
  api: VkApi,
  access: Access,
  client: GatewayPeer,
  extensions: readonly ActionCapability[],
  data: unknown,
  signal: AbortSignal,
  media?: typeof fetch,
  catalog?: ActionCatalog,
  owner?: PrivateBridgeStore,
): Promise<ActionResult> {
  const request = vkRecord(data);
  exact(request, ['target', 'generation', 'verify', 'action']);
  const { target, generation, verify } = request;
  check(
    typeof target === 'number' &&
      vkCmid(target) &&
      (isVkGroupChat(target) || vkRecord(request.action)?.purpose === 'plan') &&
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
      ['poll', 'card', 'pin', 'reply', 'plan'].includes(String(raw.purpose)),
  );
  check(
    typeof raw.purpose === 'string' &&
      (raw.reconcileOnly === undefined || typeof raw.reconcileOnly === 'boolean'),
  );
  const reconcile = raw.reconcileOnly === true;
  delete raw.reconcileOnly;
  const action = raw as unknown as ChatAction;
  const plan = action.purpose === 'plan';
  const ownerPeer = owner?.peer === target;
  const currentEpoch = () => (ownerPeer ? (owner?.link()?.epoch ?? '') : '');
  const epoch = currentEpoch();
  if (plan) {
    check(extensions.includes('edit') && (action.kind === 'publish' || action.kind === 'edit'));
    exact(raw, [
      'id',
      'kind',
      'purpose',
      'target',
      'text',
      action.kind === 'edit' ? 'version' : 'userId',
    ]);
    check(
      cmid(action.target) &&
        typeof action.text === 'string' &&
        action.text.trim() &&
        vkAnswerFits(action.text, epoch ? penekPrefix : ''),
    );
    const operation = /^plan:([1-9]\d*):([1-9]\d*)$/u.exec(action.id);
    check(
      operation &&
        Number.isSafeInteger(Number(operation[1])) &&
        Number.isSafeInteger(Number(operation[2])),
    );
    if (action.kind === 'publish') {
      check(operation[2] === '1');
      const user = actor(action.userId);
      check(isVkGroupChat(target) || target === user);
      if (epoch)
        check(
          owner?.owner.get(Number(action.target))?.step === 'bot' &&
            owner.visible(Number(action.target)),
        );
    } else {
      // Версии двух работ в одной беседе могут совпасть. Цель определяет квитанция
      // первой публикации именно этой работы, включая поколение и привязку.
      const publicationKey = hash(
        JSON.stringify(['bot', target, generation, epoch, 'plan:' + operation[1] + ':1']),
      );
      check(
        Number(operation[2]) > 1 &&
          db
            .prepare(
              `SELECT 1 FROM gateway_actions WHERE key=? AND cmid=? AND role='bot' AND purpose='plan'
        AND kind='publish' AND state='confirmed'`,
            )
            .get(publicationKey, Number(action.target)),
      );
      if (epoch) check(owner?.owner.author(epoch, Number(action.target))?.role === 'bot');
    }
  }
  const isCurrent = () => {
    const scope = access.check(target);
    return (
      !signal.aborted &&
      epoch === currentEpoch() &&
      scope?.generation === generation &&
      !!scope?.verified &&
      !!scope.allowed
    );
  };
  const guard = {
    ...(epoch && plan && { requirePenekPrefix: true }),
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
  if (action.kind === 'inspect' && action.purpose === 'reply' && extensions.includes('reaction')) {
    exact(raw, ['id', 'kind', 'purpose', 'target']);
    check(cmid(action.target));
    await message(api, target, action.target!, guard);
    const page = vkRecord(
      await api.request(
        'messages.getMessagesReactions',
        { peer_id: target, cmids: Number(action.target) },
        guard,
      ),
    );
    const item =
      Array.isArray(page?.items) && page.items.length === 1 ? vkRecord(page.items[0]) : undefined;
    check(isCurrent() && item?.cmid === Number(action.target) && Array.isArray(item.counters));
    let total = 0;
    for (const counter of item.counters) {
      const n = vkRecord(counter)?.count;
      check(typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);
      total += n;
    }
    return { status: 'confirmed', reactions: total };
  }
  if (action.kind === 'pin' || action.kind === 'react') {
    if (action.kind === 'pin') {
      exact(raw, [
        'id',
        'kind',
        'purpose',
        'target',
        'targetHash',
        'previous',
        'previousHash',
        'userId',
      ]);
      check(
        action.purpose === 'pin' &&
          extensions.includes('pin') &&
          (action.previous === null || cmid(action.previous)) &&
          typeof action.targetHash === 'string',
      );
      if (action.userId !== undefined) actor(action.userId);
    } else {
      exact(raw, ['id', 'kind', 'purpose', 'target', 'reaction']);
      check(
        action.purpose === 'reply' &&
          extensions.includes('reaction') &&
          (action.reaction === 0 ||
            catalog?.reactionChoices.some((item) => item.id === action.reaction)),
      );
    }
    check(cmid(action.target));
    return mutate(db, api, target, generation, action, guard, reconcile);
  }
  // messages.unpin не принимает cmid. Без точного выбора не снимаем закреп.
  const community = Number(
    db.prepare('SELECT community FROM gateway_stream WHERE id=1').pluck().get(),
  );
  if (action.kind === 'edit' || action.kind === 'publish' || action.kind === 'sticker') {
    const edit = action.kind === 'edit';
    const sticker = action.kind === 'sticker';
    exact(raw, [
      'id',
      'kind',
      'purpose',
      'target',
      ...(sticker
        ? ['sticker']
        : [
            'text',
            'choice',
            'userId',
            ...(edit ? ['version', 'targetHash'] : ['attachments', 'latitude', 'longitude']),
          ]),
    ]);
    if (action.userId !== undefined) actor(action.userId);
    if (action.target !== undefined) check(cmid(action.target));
    if (edit) check(extensions.includes('edit') && action.target && vkCmid(action.version));
    if (sticker)
      check(
        action.purpose === 'reply' &&
          action.target &&
          extensions.includes('sticker') &&
          catalog?.stickerChoices.some((item) => item.id === action.sticker),
      );
    else
      check(
        typeof action.text === 'string' &&
          (!!action.text.trim() || action.attachments?.length) &&
          vkAnswerFits(action.text, epoch ? penekPrefix : ''),
      );
    if (action.latitude !== undefined || action.longitude !== undefined)
      check(
        extensions.includes('map') &&
          !action.attachments &&
          !action.choice &&
          typeof action.latitude === 'number' &&
          Math.abs(action.latitude) <= 90 &&
          typeof action.longitude === 'number' &&
          Math.abs(action.longitude) <= 180,
      );
    if (action.choice !== undefined) {
      check(
        vkRecord(action.choice) &&
          extensions.includes('buttons') &&
          action.purpose !== 'reply' &&
          (reconcile || edit || canUseButtons(db, target, actor(action.userId))),
      );
      if (action.purpose === 'card') check(action.choice.userId);
    }
    if (action.attachments)
      check(
        extensions.includes('mixedAttachments') &&
          action.purpose === 'reply' &&
          !action.choice &&
          Array.isArray(action.attachments),
      );
    const choiceActor =
      action.choice?.userId !== undefined ? actor(action.choice.userId) : undefined;
    const previous = edit
      ? publication(db, target, generation, epoch, Number(action.target))
      : undefined;
    const key = hash(JSON.stringify(['bot', target, generation, epoch, action.id]));
    const existing = db.prepare('SELECT 1 FROM gateway_actions WHERE key=?').get(key);
    let refs: string[] | undefined;
    const digest = owner && epoch ? (value: string) => owner.owner.digest(epoch, value) : undefined;
    if (!existing) {
      check(!reconcile);
      if (edit)
        check(
          previous &&
            previous.role === 'bot' &&
            previous.purpose === action.purpose &&
            previous.revision === action.version &&
            (action.targetHash === undefined || action.targetHash === previous.content) &&
            previous.attachments === hash(''),
        );
      const source = action.target && (await message(api, target, action.target, guard));
      if (plan && !edit) check(source && source.from_id === actor(action.userId));
      if (previous) check(source && matchesPublication(source, previous, community, digest));
      if (plan && edit && !isVkGroupChat(target)) {
        const result = vkRecord(
          await api.request('messages.getConversationsById', { peer_ids: String(target) }, guard),
        );
        const row =
          Array.isArray(result?.items) && result.items.length === 1
            ? vkRecord(result.items[0])
            : undefined;
        const settings = vkRecord(row?.chat_settings);
        check(
          vkRecord(row?.peer)?.id === target &&
            vkRecord(row?.can_write)?.allowed === true &&
            !vkRecord(row?.pinned_message) &&
            !vkRecord(settings?.pinned_message) &&
            !!source &&
            !source.is_pinned,
        );
      }
      if (edit && (action.purpose === 'reply' || (plan && isVkGroupChat(target)))) {
        const { pinned } = await inspect(
          api,
          target,
          { kind: 'inspect', id: action.id, purpose: 'pin' },
          guard,
        );
        check(pinned !== undefined && pinned !== action.target);
      }
      if (action.attachments)
        refs = await sourceReferences(
          action.attachments,
          guard,
          (id) => message(api, target, id, guard),
          media,
          async (format, mediaType, bytes) => {
            check(await guard.allow());
            if (format === 'thumbnail')
              return api.uploadReplyPhoto?.(target, {
                mediaType,
                base64: bytes.toString('base64'),
              });
            return api.uploadBridgeDocument?.(target, {
              name: mediaType === 'image/png' ? 'photo.png' : 'photo.jpg',
              mediaType,
              bytes,
            });
          },
        );
      check(await guard.allow());
    }
    return deliverAction({
      db,
      api,
      peer: target,
      generation,
      community,
      epoch,
      ...(digest && { digest }),
      action,
      guard,
      ...(previous && { prior: previous }),
      ...(refs && { references: refs }),
      ...(choiceActor && { choiceActor }),
    });
  }
  throw new VkRequestCancelled();
}
