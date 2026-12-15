import { parseVkIncoming, vkRecord, type VkIncoming } from '../channels/vk/normalize';
import { vkRecapChange } from '../channels/vk/recap-recovery';
import { VkApiError, type VkApi } from '../channels/vk/api';
import { vkReplayWindowMs } from '../channels/vk/outbound';
import { waitForVkRead } from '../channels/vk/rate-limit';
import { directRequest, type Access } from './availability';
import { observeButtons, readButton } from './choices';
import { gatewayReceipts } from './receipts';
import type { OwnerRouting } from './routing';
import type { GatewayStore } from './storage';
import type { BotPeers } from './peers';

type Event = { message: VkIncoming } | { control: unknown };

// Даже в уведомлениях о правке не пересылаем сырое вложение, ссылку или ключ доступа.
export function safeVoiceChange(update: unknown, community: number) {
  const change = vkRecapChange(update, community);
  if (!change) return;
  const object = vkRecord(vkRecord(update)?.object);
  const row = vkRecord(object?.message) ?? object;
  const identity = {
    peer_id: Number(change.chat.slice(3)),
    conversation_message_id: Number(change.platformId),
  };
  const event = { type: change.deleted ? 'message_delete' : 'message_edit', group_id: community };
  const minimal = { ...event, object: identity };
  if (change.deleted || row?.deleted || row?.is_deleted) return minimal;
  const parsed = parseVkIncoming(
    { type: 'message_new', group_id: community, object: { message: row } },
    community,
  );
  if (
    parsed.kind !== 'message' ||
    !parsed.message.attachments.some((item) => item.voiceTranscript?.state === 'ready')
  )
    return minimal;
  const message = parsed.message;
  const attachments = message.attachments.map(({ reference, voiceTranscript }) => {
    if (!voiceTranscript || !reference) return { type: 'unknown' };
    const [owner_id, id] = reference.split(':').map(Number);
    return {
      type: 'audio_message',
      audio_message: {
        owner_id,
        id,
        ...(voiceTranscript.state === 'ready' && {
          transcript_state: 'done',
          transcript: voiceTranscript.text,
        }),
      },
    };
  });
  return {
    ...event,
    object: {
      message: {
        ...identity,
        date: message.timestamp / 1000,
        from_id: message.authorId,
        text: message.literalText ?? message.text,
        attachments,
      },
    },
  };
}

export function gatewayInbound(options: {
  store: GatewayStore;
  peers: BotPeers;
  owner: OwnerRouting;
  api: VkApi;
  access: Access;
  community: number;
  signal: AbortSignal;
}) {
  const { store, peers, owner, api, access, community, signal } = options;
  const receipts = gatewayReceipts(store.db);
  const received = store.db.prepare('UPDATE gateway_stream SET received=1 WHERE received=0');
  const keyFor = (msg: VkIncoming) => `vk:${msg.peerId}/${msg.cmid}`;
  async function unavailable(message: VkIncoming) {
    const key = keyFor(message);
    if (message.ownerRouted) {
      if (receipts.begin(key, 'missed')) owner.botUnavailable(message.cmid, false);
      return true;
    }
    if (!access.canNotify(message.peerId) || !directRequest(message, community)) {
      if (!receipts.begin(key, 'missed')) receipts.change(key, 'notice', 'missed');
      return true;
    }
    receipts.begin(key, 'notice');
    const entry = receipts.find(key);
    if (!entry || entry.state !== 'notice') return true;
    const remaining = entry.stamp + vkReplayWindowMs - Date.now();
    if (remaining <= 0 || remaining > vkReplayWindowMs) {
      receipts.change(key, 'notice', 'uncertain');
      return true;
    }
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(Math.min(3500, remaining))]);
    try {
      const result = await waitForVkRead(
        api.request(
          'messages.send',
          {
            peer_ids: String(message.peerId),
            message: 'Пенёк недоступен',
            random_id: entry.send_id!,
            dont_parse_links: 1,
            disable_mentions: 1,
          },
          { signal: timeout, isCurrent: () => access.canNotify(message.peerId) },
        ),
        timeout,
      );
      const row = Array.isArray(result) && vkRecord(result[0]);
      if (!row || row.peer_id !== message.peerId) throw Error('gateway_notice');
      if (row.error) throw new VkApiError(Number(vkRecord(row.error)?.error_code));
      if (
        !Number.isSafeInteger(row.conversation_message_id) ||
        Number(row.conversation_message_id) < 1
      )
        throw Error('gateway_notice');
      receipts.change(key, 'notice', 'sent');
      return true;
    } catch (error) {
      // Постоянный отказ в одной личке не должен останавливать Long Poll.
      if (error instanceof VkApiError && error.code && ![6, 10].includes(error.code)) {
        receipts.change(key, 'notice', 'missed');
        return true;
      }
      // Следующий проход использует тот же random_id. Задача Пеньку уже не выдаётся.
      return false;
    }
  }
  async function uncertain(msg: VkIncoming) {
    const key = keyFor(msg);
    const peer = peers.current;
    if (peer) {
      const handled = await peer
        .call('receipt', { peer: msg.peerId, id: msg.cmid }, 1200)
        .catch(() => false);
      if (handled === true) {
        receipts.change(key, 'issued', 'accepted');
        return;
      }
    }
    if (receipts.change(key, 'issued', 'uncertain') && msg.ownerRouted)
      owner.botUnavailable(msg.cmid, true);
  }
  async function dispatch(events: Event[], inspect: boolean) {
    await peers.pulse();
    const client = peers.current;
    const items = events.flatMap((e) => ('message' in e ? [e.message] : []));
    if (!client) {
      if (inspect) return true;
      return (await Promise.all(items.map(unavailable))).every(Boolean);
    }
    if (!inspect) {
      for (const message of items) {
        access.observe(message.peerId);
        receipts.begin(keyFor(message), 'issued');
      }
    }
    try {
      const result = vkRecord(
        await client.call(inspect ? 'inspect' : 'events', events, 10000, signal),
      );
      if (!result?.accepted) throw Error('gateway_dispatch');
      const state = vkRecord(result.status);
      if (peers.current === client && state) access.update(state.chats);
      if (!inspect)
        for (const message of items) receipts.change(keyFor(message), 'issued', 'accepted');
    } catch {
      if (inspect) return false;
      await Promise.all(items.map(uncertain));
    }
    return true;
  }
  async function processPage(updates: readonly unknown[], inspect = false) {
    if (signal.aborted) return false;
    if (updates.length) received.run();
    const events: Event[] = [];
    const separate: Promise<boolean>[] = [];
    const page = new Set<string>();
    for (const update of updates) {
      if (vkRecord(update)?.type === 'message_event') {
        if (!inspect) {
          const button = readButton(
            store.db,
            community,
            access,
            update,
            owner.store.link()?.epoch ?? undefined,
          );
          if (button?.purpose === 'question') owner.button(button);
          if (
            button &&
            button.purpose !== 'question' &&
            peers.ready() &&
            peers.supports('buttons')
          ) {
            // Выдаём событие ровно один раз и в порядке страницы. Отдельный
            // обработчик не запускает журнальную или модельную ветку сообщения.
            await peers.current?.call('choice', button, 8000, signal).catch(() => false);
          }
        }
        continue;
      }
      const event = parseVkIncoming(update, community);
      if (event.kind === 'membership') {
        const peer = Number(event.chatId.slice(3));
        if (event.affectsConnection) {
          access.invalidate(peer);
          if (!peers.current && !inspect)
            store.db.exec('UPDATE gateway_stream SET gap=gap+1 WHERE id=1');
        }
        events.push({ control: update });
        continue;
      }
      if (event.kind !== 'message') {
        const control = safeVoiceChange(update, community);
        if (control) events.push({ control });
        continue;
      }
      const msg = event.message;
      const key = keyFor(msg);
      if (page.has(key)) continue;
      page.add(key);
      const prior = receipts.find(key);
      if (prior) {
        if (
          !inspect &&
          prior.state === 'accepted' &&
          msg.attachments.some((item) => item.voiceTranscript?.state === 'ready')
        ) {
          const control = safeVoiceChange(
            { type: 'message_edit', group_id: community, object: vkRecord(update)?.object },
            community,
          );
          if (control) events.push({ control });
        }
        if (!inspect && prior.state === 'issued') {
          const routed =
            msg.peerId === owner.store.peer && owner.store.owner.get(msg.cmid)?.step === 'bot';
          separate.push(uncertain(routed ? { ...msg, ownerRouted: true } : msg).then(() => true));
        }
        if (!inspect && prior.state === 'notice') separate.push(unavailable(msg));
        continue;
      }
      if (!inspect && msg.authorId > 0) observeButtons(store.db, msg.peerId, msg.authorId, update);
      if (msg.peerId === owner.store.peer) {
        if (msg.authorId !== msg.peerId) continue;
        if (inspect) {
          // Даже до привязки сообщение может содержать одноразовый код.
          // Проверку и выбор адресата выполняет только route на проходе доставки.
          continue;
        }
        // Только эта ветка может ожидать перечитывания исходника после согласия.
        separate.push(
          owner.route(msg).then(async (routed) => {
            if (!routed) return true;
            if (routed.ownerRouted && !owner.store.visible(routed.cmid)) return true;
            const old = receipts.find(keyFor(routed));
            if (old) {
              if (old.state === 'issued') await uncertain(routed);
              return true;
            }
            return dispatch([{ message: routed }], false);
          }),
        );
      } else events.push({ message: msg });
    }
    if (events.length) separate.push(dispatch(events, inspect));
    return (await Promise.all(separate)).every(Boolean);
  }
  return {
    inspect: (updates: readonly unknown[]) => processPage(updates, true),
    async beforeReplay() {
      const peer = peers.current;
      return peer
        ? (await peer.call('replay', null, 8000, signal).catch(() => false)) === true
        : true;
    },
    onUpdates: (updates: readonly unknown[]) => processPage(updates).catch(() => false),
    cleanup: receipts.cleanup,
  };
}
