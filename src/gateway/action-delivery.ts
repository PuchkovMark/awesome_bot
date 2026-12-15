import { createHash, randomInt } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ActionResult, ChatAction } from '../contracts/actions';
import type { VkApi } from '../channels/vk/api';
import { VkApiError } from '../channels/vk/api';
import { vkCmid, vkRecord } from '../channels/vk/normalize';
import { VkRequestCancelled, type VkRequestGuard } from '../channels/vk/rate-limit';
import { choices, matchesKeyboard } from './choices';

export const actionHash = (value: string) => createHash('sha256').update(value).digest('hex');
export interface ActionReceipt {
  key: string;
  fingerprint: string;
  peer: number;
  generation: number;
  epoch: string;
  role: string;
  purpose: string;
  kind: string;
  target: number | null;
  revision: number;
  cmid: number | null;
  send_id: number | null;
  state: 'confirmed' | 'pending' | 'rejected';
  content: string;
  attachments: string;
}
export function publication(
  db: Database,
  peer: number,
  generation: number,
  epoch: string,
  cmid: number,
) {
  return db
    .prepare(
      `SELECT * FROM gateway_actions WHERE peer=? AND generation=? AND epoch=? AND cmid=?
    AND kind IN ('publish','edit') AND state='confirmed' ORDER BY revision DESC LIMIT 1`,
    )
    .get(peer, generation, epoch, cmid) as ActionReceipt | undefined;
}
export function attachmentIdentity(input: unknown) {
  if (input === undefined) return '';
  if (!Array.isArray(input)) return;
  const refs: string[] = [];
  for (const a of input) {
    const item = vkRecord(a);
    const type = item?.type;
    if (
      typeof type !== 'string' ||
      !['doc', 'photo', 'video', 'audio_message', 'sticker'].includes(type)
    )
      return;
    const object = vkRecord(item?.[type]);
    if (type === 'sticker' && vkCmid(object?.sticker_id)) refs.push('sticker' + object?.sticker_id);
    else {
      if (
        !object ||
        !Number.isSafeInteger(object.owner_id) ||
        !object.owner_id ||
        !vkCmid(object.id)
      )
        return;
      refs.push(type + object.owner_id + '_' + object.id);
    }
  }
  return refs.join(',');
}
export function matchesPublication(
  row: Record<string, unknown>,
  receipt: ActionReceipt,
  community: number,
  digest?: (value: string) => string,
) {
  if (receipt.role === 'harness' && !digest) return false;
  const refs = attachmentIdentity(row.attachments);
  return (
    row.peer_id === receipt.peer &&
    row.from_id === -community &&
    row.out === 1 &&
    !row.deleted &&
    !row.is_deleted &&
    typeof row.text === 'string' &&
    (digest ?? actionHash)(row.text) === receipt.content &&
    refs !== undefined &&
    (refs && digest ? digest(refs) : actionHash(refs)) === receipt.attachments
  );
}
interface Delivery {
  db: Database;
  api: VkApi;
  guard: VkRequestGuard;
  peer: number;
  generation: number;
  community: number;
  role?: 'bot' | 'harness';
  epoch?: string;
  choiceActor?: number;
  purpose?: 'status' | 'question' | 'result';
  action: ChatAction;
  prior?: ActionReceipt;
  references?: string[];
  randomId?: number;
  digest?: (value: string) => string;
}
export async function deliverAction(input: Delivery): Promise<ActionResult> {
  const {
    db,
    api,
    guard,
    peer,
    generation,
    community,
    action,
    prior,
    role = 'bot',
    epoch = '',
    purpose = action.purpose,
  } = input;
  const edit = action.kind === 'edit',
    sticker = action.kind === 'sticker';
  const revision = edit ? action.version! + 1 : 1;
  const key = actionHash(JSON.stringify([role, peer, generation, epoch, action.id]));
  const digest = input.digest ?? actionHash;
  const fingerprint = digest(JSON.stringify([purpose, action]));
  const rejected = { status: 'rejected' } as const;
  const unknown = { status: 'unknown' } as const;
  const get = () =>
    db.prepare('SELECT * FROM gateway_actions WHERE key=?').get(key) as ActionReceipt | undefined;
  let receipt = get();
  const existing = !!receipt;
  if (role === 'harness' && !input.digest) return rejected;
  if (receipt?.fingerprint !== undefined && receipt.fingerprint !== fingerprint) return rejected;
  if (receipt?.state === 'confirmed')
    return { status: 'confirmed', messageId: String(receipt.cmid), version: receipt.revision };
  if (receipt?.state === 'rejected' || !guard.isCurrent?.()) return rejected;
  const target = action.target ? Number(action.target) : null;
  const refs = input.references?.join(',') ?? '';
  const message = action.text ?? '';
  let keyboard: string | undefined;
  if (!receipt) {
    if (
      edit &&
      (!prior ||
        prior.revision !== action.version ||
        prior.role !== role ||
        prior.purpose !== purpose ||
        publication(db, peer, generation, epoch, target!)?.key !== prior.key)
    )
      return rejected;
    if (
      edit &&
      db
        .prepare(
          "SELECT 1 FROM gateway_actions WHERE peer=? AND generation=? AND epoch=? AND target=? AND kind='edit' AND state='pending'",
        )
        .get(peer, generation, epoch, target)
    )
      return unknown;
    const id = edit ? null : (input.randomId ?? randomInt(1, 0x80000000));
    try {
      db.transaction(() => {
        db.prepare(
          `INSERT INTO gateway_actions(key,fingerprint,peer,generation,epoch,role,purpose,kind,target,revision,cmid,send_id,state,stamp,content,attachments)
          VALUES(?,?,?,?,?,?,?,?,?,?,NULL,?,'pending',?,?,?)`,
        ).run(
          key,
          fingerprint,
          peer,
          generation,
          epoch,
          role,
          purpose,
          action.kind,
          target,
          revision,
          id,
          Date.now(),
          digest(message),
          (refs || sticker ? digest : actionHash)(
            sticker
              ? 'sticker' + action.sticker
              : refs
                  .split(',')
                  .map((ref) =>
                    ref
                      .split('_')
                      .slice(0, ref.startsWith('audio_message') ? 3 : 2)
                      .join('_'),
                  )
                  .join(','),
          ),
        );
        if (action.choice)
          keyboard = choices(db, key, action.choice, input.choiceActor ?? null, prior?.key);
        else if (
          edit &&
          prior &&
          db.prepare('SELECT 1 FROM gateway_choices WHERE action=? LIMIT 1').get(prior.key)
        )
          keyboard = JSON.stringify({ inline: true, buttons: [] });
      })();
    } catch {
      return rejected;
    }
    receipt = get()!;
  }
  function finish(cmid: number): ActionResult {
    if (!guard.isCurrent?.()) return unknown;
    db.prepare(
      "UPDATE gateway_actions SET state='confirmed',cmid=? WHERE key=? AND state='pending'",
    ).run(cmid, key);
    return { status: 'confirmed', messageId: String(cmid), version: revision };
  }
  function sameResult(row: Record<string, unknown>) {
    if (
      !matchesPublication(row, receipt!, community, input.digest) ||
      !matchesKeyboard(db, key, action.choice, row.keyboard)
    )
      return false;
    if (action.latitude !== undefined) {
      const coordinates = vkRecord(vkRecord(row.geo)?.coordinates);
      if (coordinates?.latitude !== action.latitude || coordinates.longitude !== action.longitude)
        return false;
    } else if (row.geo != null) return false;
    return (
      edit || !action.target || vkRecord(row.reply_message)?.conversation_message_id === target
    );
  }
  async function reconcile(): Promise<ActionResult> {
    if (!guard.isCurrent?.()) return unknown;
    const response = vkRecord(
      edit
        ? await api.request(
            'messages.getByConversationMessageId',
            { peer_id: peer, conversation_message_ids: target! },
            guard,
          )
        : await api.request('messages.getHistory', { peer_id: peer, count: 200 }, guard),
    );
    if (!Array.isArray(response?.items)) return unknown;
    const results = response.items
      .map(vkRecord)
      .filter(
        (m) =>
          m &&
          (edit ? m.conversation_message_id === target : m.random_id === receipt!.send_id) &&
          sameResult(m),
      );
    if (results.length !== 1) return unknown;
    const row = results[0]!;
    const cmid = vkCmid(row.conversation_message_id);
    return cmid ? finish(cmid) : unknown;
  }
  // После неопределённого исхода, включая остановку между вызовом VK и
  // сохранением квитанции, допускается только чтение фактического результата.
  if (existing) return reconcile().catch(() => unknown);
  try {
    const params = {
      message,
      dont_parse_links: 1,
      disable_mentions: 1,
      ...(keyboard && { keyboard }),
      ...(refs && { attachment: refs }),
    };
    if (edit) {
      await api.request(
        'messages.edit',
        { peer_id: peer, cmid: target!, keep_forward_messages: 1, ...params },
        guard,
      );
      return await reconcile().catch(() => unknown);
    }
    const result = await api.request(
      'messages.send',
      {
        peer_ids: String(peer),
        random_id: receipt.send_id!,
        ...(sticker ? { sticker_id: action.sticker! } : params),
        ...(action.latitude !== undefined && { lat: action.latitude, long: action.longitude! }),
        ...(target && {
          forward: JSON.stringify({
            peer_id: peer,
            conversation_message_ids: [target],
            is_reply: true,
          }),
        }),
      },
      guard,
    );
    const item = Array.isArray(result) && result.length === 1 ? vkRecord(result[0]) : undefined;
    if (item?.peer_id === peer && !item.error && vkCmid(item.conversation_message_id)) {
      // Числовая квитанция не подтверждает состав полученного сообщения.
      const response = vkRecord(
        await api
          .request(
            'messages.getByConversationMessageId',
            { peer_id: peer, conversation_message_ids: Number(item.conversation_message_id) },
            guard,
          )
          .catch(() => undefined),
      );
      const row =
        Array.isArray(response?.items) && response.items.length === 1
          ? vkRecord(response.items[0])
          : undefined;
      if (!row || row.conversation_message_id !== item.conversation_message_id || !sameResult(row))
        return unknown;
      return finish(Number(item.conversation_message_id));
    }
    if (item?.peer_id === peer && item.error && !item.conversation_message_id && !item.message_id)
      throw new VkApiError(vkCmid(vkRecord(item.error)?.error_code));
  } catch (error) {
    if (
      error instanceof VkRequestCancelled ||
      (error instanceof VkApiError && error.code && ![6, 10].includes(error.code))
    ) {
      db.prepare("UPDATE gateway_actions SET state='rejected' WHERE key=? AND state='pending'").run(
        key,
      );
      return rejected;
    }
  }
  return reconcile().catch(() => unknown);
}
