import { penekPrefix, vkAnswerFits, vkMessageLength } from '../channels/vk/outbound-text';
import type { ActionCapability } from '../contracts/actions';
import { actionHash } from './action-delivery';
import { canUseButtons } from './choices';
import { readBirthdays } from './birthdays';
import { moderate } from './moderation';
import { performAction } from './actions';
import type { Database } from 'better-sqlite3';
import type { ActionCatalog, GatewayHandler, GatewayPeer } from '../channels/vk/gateway-protocol';
import { vkRecord } from '../channels/vk/normalize';
import { VkRequestCancelled } from '../channels/vk/rate-limit';
import type { VkApiCall } from '../channels/vk/api';
import { createdFileTypes, type DocumentOutput } from '../contracts/message-document';
import type { OwnerRouting } from './routing';
import type { Access } from './availability';
import { imageType } from '../channels/vk/message-photo';
import { attachmentRelay, payload, validDocument } from './attachments';

const operations = {
  'users.get': ['user_ids'],
  'messages.getConversationMembers': ['peer_id', 'member_ids', 'offset', 'count'],
  'messages.getConversationsById': ['peer_ids', 'extended'],
  'messages.getHistory': ['peer_id', 'count', 'offset'],
  'messages.getByConversationMessageId': ['peer_id', 'conversation_message_ids'],
  'messages.isMessagesFromGroupAllowed': ['user_id', 'group_id'],
  'messages.markAsRead': ['peer_id', 'up_to_cmid'],
  'messages.setActivity': ['peer_id', 'type', 'group_id'],
  'messages.send': [
    'peer_ids',
    'message',
    'random_id',
    'dont_parse_links',
    'disable_mentions',
    'attachment',
    'keyboard',
    'forward',
  ],
  'docs.getMessagesUploadServer': ['peer_id', 'type'],
  'docs.save': ['file'],
} satisfies Partial<Record<Parameters<VkApiCall>[0], string[]>>;
const files = new Set([
  'summary.md',
  'summary.txt',
  'presentation.pptx',
  ...Object.values(createdFileTypes).map((t) => t.name),
]);
function ensure(value: unknown): asserts value {
  if (!value) throw new VkRequestCancelled();
}
function ids(value: unknown) {
  ensure(
    (typeof value === 'number' || typeof value === 'string') &&
      /^[1-9]\d{0,15}(?:,[1-9]\d{0,15}){0,999}$/u.test(String(value)),
  );
  const list = String(value).split(',').map(Number);
  ensure(list.every(Number.isSafeInteger));
  return list;
}
function verifyTextKeyboard(value: string | number) {
  const keyboard = vkRecord(JSON.parse(String(value)));
  ensure(
    keyboard?.inline === true &&
      Array.isArray(keyboard.buttons) &&
      keyboard.buttons.length > 0 &&
      keyboard.buttons.length <= 5,
  );
  for (const row of keyboard.buttons) {
    ensure(Array.isArray(row) && row.length > 0 && row.length <= 5);
    for (const entry of row) {
      const action = vkRecord(vkRecord(entry)?.action);
      ensure(
        action?.type === 'text' &&
          typeof action.label === 'string' &&
          action.label.length > 0 &&
          action.label.length <= 40,
      );
    }
  }
}
function parse(data: unknown) {
  const request = vkRecord(data);
  ensure(typeof request?.method === 'string' && Object.hasOwn(operations, request.method));
  const method = request.method as keyof typeof operations;
  const args = vkRecord(request.parameters);
  ensure(args);
  const fields: readonly string[] = operations[method];
  for (const [k, value] of Object.entries(args)) {
    ensure(
      fields.includes(k) &&
        (typeof value === 'string' || typeof value === 'number') &&
        String(value).length <= 32768,
    );
  }
  return { method, args: args as Record<string, string | number>, verify: request.verify };
}
export function botOperations(
  db: Database,
  owner: OwnerRouting,
  access: Access,
  peer: GatewayPeer,
  request?: typeof fetch,
  extensions?: readonly ActionCapability[],
  catalog?: ActionCatalog,
): GatewayHandler {
  const api = owner.botApi;
  const store = owner.store;
  const epoch = (target: number) => (target === store.peer ? (store.link()?.epoch ?? null) : null);
  const canRead = (target: number, source: number) =>
    target !== store.peer || !source || store.visible(source);
  const valid = (target: number) => target === store.peer || access.known(target);
  // Личное уведомление может предшествовать разговору. Разрешение VK
  // действует только на отправку и не открывает чтение чужой истории.
  const permission = new Map<number, number>();
  const writable = (target: number) => valid(target) || (permission.get(target) ?? 0) > Date.now();
  const generationFor = (target: number) => access.check(target)?.generation;
  function refresh(target: number, data: unknown) {
    const scope = vkRecord(data)?.scope;
    if (scope === undefined) return;
    access.update([scope], target);
    ensure(generationFor(target) === vkRecord(scope)?.generation);
  }
  const media = attachmentRelay(
    (grant) =>
      valid(grant.peer) &&
      canRead(grant.peer, grant.source) &&
      epoch(grant.peer) === grant.epoch &&
      generationFor(grant.peer) === grant.generation,
    request,
    generationFor,
  );
  void peer.closed.then(
    () => media.close(),
    () => media.close(),
  );
  const remember = (target: number, reference: string, bytes: number) => {
    db.prepare(
      'INSERT OR REPLACE INTO gateway_uploads(peer,reference,created,generation,epoch,bytes) VALUES(?,?,?,?,?,?)',
    ).run(target, reference, Date.now(), generationFor(target) ?? null, epoch(target), bytes);
    return reference;
  };
  const received = db
    .prepare("SELECT 1 FROM gateway_receipts WHERE key=? AND state IN ('issued','accepted')")
    .pluck();
  const uploaded = db
    .prepare(
      'SELECT bytes FROM gateway_uploads WHERE peer=? AND reference=? AND generation IS ? AND epoch IS ?',
    )
    .pluck();
  async function upload(data: unknown, signal: AbortSignal) {
    const row = vkRecord(data);
    const target = Number(row?.peer);
    refresh(target, data);
    ensure(
      row &&
        Number.isSafeInteger(target) &&
        (valid(target) || (row.kind === 'private' && writable(target))) &&
        !signal.aborted,
    );
    const bytes = payload(row.base64);
    ensure(bytes.length <= 8 * 1024 * 1024);
    if (row.kind === 'document' && typeof row.name === 'string')
      ensure(validDocument(row.name, bytes));
    if (row.kind === 'image/jpeg' || row.kind === 'image/png')
      ensure(imageType(bytes) === row.kind);
    const before = epoch(target);
    const scope = generationFor(target);
    let ref;
    if (row.kind === 'private') ref = await api.uploadPrivateDocument?.(target, bytes);
    else if (row.kind === 'document' && typeof row.name === 'string' && files.has(row.name)) {
      const current = () => {
        const state = access.check(target);
        return (
          !signal.aborted &&
          valid(target) &&
          before === epoch(target) &&
          scope === state?.generation &&
          (!state || !!(state.verified && state.allowed))
        );
      };
      ensure(current());
      ref = await api.uploadDocument?.(
        target,
        { name: row.name as DocumentOutput['name'], bytes },
        {
          signal,
          isCurrent: current,
          allow: async () =>
            current() &&
            (row.verify === undefined ||
              (typeof row.verify === 'string' &&
                (await peer.call('authorize', row.verify, 2000, signal)) === true)) &&
            current(),
        },
      );
      ensure(current());
    } else if (row.kind === 'image/jpeg' || row.kind === 'image/png')
      ref = await api.uploadReplyPhoto?.(target, {
        mediaType: row.kind,
        base64: bytes.toString('base64'),
      });
    ensure(
      ref &&
        !signal.aborted &&
        before === epoch(target) &&
        writable(target) &&
        scope === generationFor(target),
    );
    return remember(target, ref, bytes.length);
  }
  return async (operation, data, signal) => {
    if (operation === 'birthdays') return readBirthdays(api, access, data, signal);
    if (operation === 'moderate') return moderate(db, api, access, peer, data, signal);
    if (operation === 'buttons' && extensions?.includes('buttons')) {
      const input = vkRecord(data);
      const chat = Number(input?.peer);
      const row = access.check(chat);
      return (
        !!row?.verified &&
        !!row.allowed &&
        chat >= 2000000000 &&
        canUseButtons(db, chat, Number(input?.user))
      );
    }
    if (operation === 'action' && extensions)
      return performAction(
        db,
        api,
        access,
        peer,
        extensions,
        data,
        signal,
        request,
        catalog,
        store,
      );
    if (operation === 'upload') return upload(data, signal);
    if (operation === 'file') return media.consume(data, signal);
    ensure(operation === 'operation');
    const { method, args, verify } = parse(data);
    if (args.group_id !== undefined) ensure(args.group_id === store.community);
    if (method === 'users.get') {
      ids(args.user_ids);
      return api.request(method, args, { signal });
    }
    let target: number;
    let audioBytes = 0;
    if (method === 'docs.save') {
      const upload = media.takeUpload(String(args.file));
      target = upload.peer;
      args.file = upload.file;
      audioBytes = upload.bytes;
    } else {
      const list = ids(args.peer_id ?? args.peer_ids ?? args.user_id);
      ensure(list.length === 1 || method === 'messages.getConversationsById');
      target = list[0]!;
      if (method === 'messages.markAsRead') {
        const cmid = args.up_to_cmid;
        const scope = vkRecord(vkRecord(data)?.scope);
        // Не допускаем прочтения всего диалога или чужой части лички владельца.
        ensure(
          typeof verify === 'string' &&
            verify &&
            args.peer_id === target &&
            typeof cmid === 'number' &&
            Number.isSafeInteger(cmid) &&
            cmid > 0 &&
            scope?.peer === target &&
            scope.allowed === true &&
            canRead(target, cmid) &&
            received.get('vk:' + target + '/' + cmid) === 1,
        );
        const previous = access.check(target);
        ensure(!previous?.verified || previous.generation === scope.generation);
      }
      refresh(target, data);
      if (
        method !== 'messages.isMessagesFromGroupAllowed' &&
        method !== 'messages.getConversationsById' &&
        method !== 'messages.getConversationMembers'
      )
        ensure(list.every(method === 'messages.send' ? writable : valid));
    }
    if (args.conversation_message_ids !== undefined) ids(args.conversation_message_ids);
    if (method === 'messages.getHistory')
      ensure(Number(args.count) <= 200 && Number(args.count) > 0);
    if (method === 'docs.getMessagesUploadServer') ensure(args.type === 'audio_message');
    if (method === 'messages.setActivity') ensure(args.type === 'typing');
    const ordinary = vkRecord(data)?.ordinaryReply;
    if (method === 'messages.send') {
      ensure(
        Number.isSafeInteger(args.random_id) &&
          args.random_id &&
          typeof args.message === 'string' &&
          Buffer.byteLength(args.message) <= vkMessageLength.value &&
          (ordinary === 'after_upload_failure'
            ? !args.keyboard &&
              !args.attachment &&
              Buffer.byteLength((epoch(target) ? penekPrefix : '') + args.message) <=
                vkMessageLength.value
            : ordinary !== true || vkAnswerFits(args.message, epoch(target) ? penekPrefix : '')),
      );
      if (args.keyboard !== undefined) verifyTextKeyboard(args.keyboard);
      if (args.attachment !== undefined) {
        const refs = String(args.attachment).split(',');
        ensure(refs.length <= 10 && refs.length === new Set(refs).size);
        let count = 0;
        for (const ref of refs) {
          if (ref.startsWith('audio_message')) ensure(refs.length === 1);
          const bytes = uploaded.get(target, ref, generationFor(target) ?? null, epoch(target));
          ensure(typeof bytes === 'number' && bytes > 0 && bytes <= 8 * 1024 * 1024);
          count += bytes;
          ensure(count <= 16 * 1024 * 1024);
        }
      }
      if (args.forward !== undefined) {
        const quoted = vkRecord(JSON.parse(String(args.forward)));
        const cmids = quoted?.conversation_message_ids;
        ensure(
          quoted?.peer_id === target &&
            quoted.is_reply === true &&
            Object.keys(quoted).length === 3 &&
            Array.isArray(cmids) &&
            cmids.length === 1 &&
            canRead(target, ids(cmids[0])[0]!),
        );
      }
    }
    const before = epoch(target);
    const generation = generationFor(target);
    const known = valid(target);
    const current = () =>
      !signal.aborted &&
      epoch(target) === before &&
      (!known || valid(target)) &&
      (method !== 'messages.markAsRead' ||
        (!!access.check(target)?.allowed && canRead(target, Number(args.up_to_cmid)))) &&
      generation === generationFor(target);
    // В личке передаём VK адрес пользователя. По сокету принимаем только
    // peer_id и проверяем его тем же способом, что и для остальных запросов.
    const parameters =
      method === 'messages.setActivity' && target < 2_000_000_000
        ? { user_id: target, type: 'typing', group_id: store.community }
        : args;
    const result = await api.request(method, parameters, {
      signal,
      isCurrent: current,
      ...(verify != null && {
        allow: async () =>
          current() && (await peer.call('authorize', verify, 2000, signal)) === true && current(),
      }),
    });
    ensure(current());
    if (
      method === 'messages.send' &&
      extensions?.includes('edit') &&
      generation !== undefined &&
      target >= 2_000_000_000 &&
      verify &&
      (ordinary === true || ordinary === 'after_upload_failure') &&
      !args.keyboard &&
      !args.attachment
    ) {
      const line = Array.isArray(result) && result.length === 1 ? vkRecord(result[0]) : undefined;
      const cmid = line?.conversation_message_id;
      if (
        line?.peer_id === target &&
        !line.error &&
        typeof cmid === 'number' &&
        Number.isSafeInteger(cmid) &&
        cmid > 0
      ) {
        const key = actionHash(JSON.stringify(['ordinary', target, generation, args.random_id]));
        db.prepare(
          `INSERT OR IGNORE INTO gateway_actions(key,fingerprint,peer,generation,epoch,role,purpose,kind,target,revision,cmid,send_id,state,stamp,content,attachments)
          VALUES(?,?,?,?,'','bot','reply','publish',NULL,1,?,?,'confirmed',?,?,?)`,
        ).run(
          key,
          actionHash(JSON.stringify(args)),
          target,
          generation,
          cmid,
          args.random_id,
          Date.now(),
          actionHash(String(args.message)),
          actionHash(''),
        );
      }
    }
    if (method === 'messages.isMessagesFromGroupAllowed' && verify != null && target < 2000000000) {
      const permitted = vkRecord(result)?.is_allowed;
      permission.delete(target);
      if (permitted === true || permitted === 1) {
        if (permission.size >= 1024) permission.delete(permission.keys().next().value!);
        permission.set(target, Date.now() + 15_000);
      }
    }
    if (method === 'messages.getConversationsById') {
      const page = vkRecord(result);
      ensure(Array.isArray(page?.items));
      return {
        items: page.items.map((row: unknown) => {
          const value = vkRecord(row);
          return {
            peer: value?.peer,
            can_write: value?.can_write,
            chat_settings: {
              state: vkRecord(value?.chat_settings)?.state,
              title: vkRecord(value?.chat_settings)?.title,
              owner_id: vkRecord(value?.chat_settings)?.owner_id,
              acl: {
                can_use_mass_mentions: vkRecord(vkRecord(value?.chat_settings)?.acl)
                  ?.can_use_mass_mentions,
              },
            },
          };
        }),
      };
    }
    if (method === 'docs.save') {
      const audio = vkRecord(vkRecord(result)?.audio_message);
      if (audio?.owner_id && audio.id)
        remember(
          target,
          'audio_message' + Number(audio.owner_id) + '_' + Number(audio.id),
          audioBytes,
        );
    }
    if (
      method === 'messages.getHistory' ||
      method === 'messages.getByConversationMessageId' ||
      method.startsWith('docs.')
    ) {
      return media.redact(result, target, before);
    }
    return result;
  };
}
