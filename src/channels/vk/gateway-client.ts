import { randomUUID } from 'node:crypto';
import { connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { createVkApi, type VkApi, type VkApiCall } from './api';
import type {
  ActionCapability,
  ActionPort,
  ActionResult,
  ChatChoice,
} from '../../contracts/actions';
import {
  actionCatalog,
  actionCapabilities,
  actionVersion,
  planVersion,
  birthdayVersion,
  moderationVersion,
  gatewayPeer,
  routedInput,
  type GatewayPeer,
} from './gateway-protocol';
import { vkRecord, type VkIncoming } from './normalize';
import { isVkUserId } from '../../contracts/vk-user';
import { VkRequestCancelled, type VkRequestGuard } from './rate-limit';
import type { VkPollTransport } from './long-poll';

export interface BotSnapshot {
  readonly ready: boolean;
  readonly chats: readonly { peer: number; generation: number; allowed: boolean }[];
}
export interface ClientOptions {
  socket: string;
  community: number;
  owner: number;
  snapshot: () => BotSnapshot;
}
async function allowed(guard: VkRequestGuard | undefined) {
  return (
    !guard?.signal?.aborted &&
    guard?.isCurrent?.() !== false &&
    (!guard?.allow || (await guard.allow())) &&
    !guard?.signal?.aborted &&
    guard?.isCurrent?.() !== false
  );
}
export function gatewayClient(options: ClientOptions) {
  let current: GatewayPeer | undefined;
  const checks = new Map<string, VkRequestGuard>();
  let catalog = actionCatalog(undefined);
  let extensions: readonly ActionCapability[] | undefined;
  let planEnabled = false;
  let birthdayEnabled = false;
  let moderation = false;
  let handler: ((event: ChatChoice) => Promise<void>) | undefined;
  const authorizations = new Map<
    string,
    { target: number; generation: number; guard: VkRequestGuard }
  >();
  const remote = () => {
    if (!current) throw new VkRequestCancelled();
    return current;
  };
  const scopeFor = (target: number) =>
    Number.isSafeInteger(target)
      ? options.snapshot().chats.find((c) => c.peer === target)
      : undefined;
  const actions: ActionPort = {
    async perform(scope, action, allow, signal) {
      const target = Number(scope.chatId.slice(3));
      const peer = current;
      const reject = { status: 'rejected' } as const;
      const guard: VkRequestGuard = {
        ...(signal && { signal }),
        allow,
        isCurrent() {
          const row = scopeFor(target);
          return (
            peer === current &&
            options.snapshot().ready &&
            !!row?.allowed &&
            row.generation === scope.generation
          );
        },
      };
      if (
        !peer ||
        !extensions ||
        scope.chatId !== `vk:${target}` ||
        (action.purpose === 'plan'
          ? !planEnabled || !extensions.includes('edit')
          : target < 2_000_000_000) ||
        !(await allowed(guard))
      )
        return reject;
      const verify = randomUUID();
      authorizations.set(verify, { target, generation: scope.generation, guard });
      try {
        const result = vkRecord(
          await peer.call(
            'action',
            { target, generation: scope.generation, action, verify },
            30000,
            signal,
          ),
        );
        if (!result || !['confirmed', 'unknown', 'rejected'].includes(String(result.status)))
          return { status: 'unknown' };
        return result as unknown as ActionResult;
      } catch (error) {
        return error instanceof VkRequestCancelled ? reject : { status: 'unknown' };
      } finally {
        authorizations.delete(verify);
      }
    },
  };
  const birthdays: import('../../contracts/adapter').ReadBirthdays = async (
    scope,
    users,
    signal,
  ) => {
    const target = Number(scope.chatId.slice(3));
    const peer = current;
    const valid = () => {
      const row = scopeFor(target);
      return (
        birthdayEnabled &&
        peer === current &&
        !signal.aborted &&
        options.snapshot().ready &&
        !!row?.allowed &&
        row.generation === scope.generation
      );
    };
    const result = new Map<
      import('../../contracts/identifiers').UserId,
      { day: number; month: number } | null
    >();
    if (!peer || !valid() || scope.chatId !== 'vk:' + target || !users.every(isVkUserId))
      return result;
    const rows = await peer.call(
      'birthdays',
      { peer: target, generation: scope.generation, users: users.map((id) => Number(id.slice(3))) },
      8000,
      signal,
    );
    if (!valid() || !Array.isArray(rows)) return result;
    for (const raw of rows) {
      const row = vkRecord(raw);
      if (typeof row?.id !== 'number') throw new VkRequestCancelled();
      const user = `vk:${row.id}` as const;
      if (!users.includes(user) || result.has(user)) throw new VkRequestCancelled();
      if (row.day === undefined && row.month === undefined) result.set(user, null);
      else if (
        typeof row.day === 'number' &&
        typeof row.month === 'number' &&
        Number.isInteger(row.day) &&
        Number.isInteger(row.month) &&
        row.month >= 1 &&
        row.month <= 12 &&
        row.day >= 1 &&
        row.day <= new Date(Date.UTC(2000, row.month, 0)).getUTCDate()
      )
        result.set(user, { day: row.day, month: row.month });
    }
    return result;
  };
  const moderate: import('../../contracts/moderation').Moderate = async (
    scope,
    action,
    allow,
    signal,
  ) => {
    const target = Number(scope.chatId.slice(3)),
      peer = current;
    const generation = scope.generation;
    const guard = {
      signal,
      allow,
      isCurrent: () => {
        const row = scopeFor(target);
        return (
          moderation &&
          peer === current &&
          options.snapshot().ready &&
          !!row?.allowed &&
          row.generation === generation
        );
      },
    };
    if (!peer || scope.chatId !== `vk:${target}` || target <= 2000000000 || !(await allowed(guard)))
      return 'rejected';
    const verify = randomUUID();
    authorizations.set(verify, { target, generation, guard });
    try {
      const status = await peer.call(
        'moderate',
        { target, generation, verify, action },
        15000,
        signal,
      );
      return status === 'confirmed' || status === 'rejected' ? status : 'unknown';
    } catch {
      return 'unknown';
    } finally {
      authorizations.delete(verify);
    }
  };
  const request: VkApiCall = async (method, parameters, guard) => {
    const peer = remote();
    if (!(await allowed(guard))) throw new VkRequestCancelled();
    const id = randomUUID();
    if (guard) checks.set(id, guard);
    try {
      if (method === 'messages.send' && guard?.beforeSend && !guard.beforeSend())
        throw new VkRequestCancelled();
      return await peer.call(
        'operation',
        {
          method,
          parameters,
          verify: guard ? id : null,
          ...(guard?.ordinaryReply && { ordinaryReply: guard.ordinaryReply }),
          scope: scopeFor(Number(parameters.peer_id ?? parameters.peer_ids ?? parameters.user_id)),
        },
        20000,
        guard?.signal,
      );
    } finally {
      checks.delete(id);
    }
  };
  async function upload(
    peer: number,
    kind: string,
    bytes: Uint8Array,
    name?: string,
    guard?: VkRequestGuard,
  ) {
    const gateway = remote();
    if (guard && !(await allowed(guard))) throw new VkRequestCancelled();
    const verify = randomUUID();
    if (guard) checks.set(verify, guard);
    try {
      const result = await gateway.call(
        'upload',
        {
          peer,
          kind,
          name,
          scope: scopeFor(peer),
          base64: Buffer.from(bytes).toString('base64'),
          ...(guard && { verify }),
        },
        30000,
        guard?.signal,
      );
      if (typeof result !== 'string' || !result) throw Error('gateway_upload');
      return result;
    } finally {
      checks.delete(verify);
    }
  }
  const api: VkApi = {
    ...createVkApi(options.community, request),
    request,
    getLongPollServer: async () => {
      throw new VkRequestCancelled();
    },
    uploadReplyPhoto: (peer, file) =>
      upload(peer, file.mediaType, Buffer.from(file.base64, 'base64')),
    uploadDocument: (peer, file, guard) => upload(peer, 'document', file.bytes, file.name, guard),
    uploadPrivateDocument: (peer, data) => upload(peer, 'private', data),
  };
  const media: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const file = init?.body instanceof FormData ? init.body.get('file') : null;
    const base64 =
      file instanceof Blob ? Buffer.from(await file.arrayBuffer()).toString('base64') : undefined;
    const result = vkRecord(
      await remote().call('file', { url, base64 }, 20000, init?.signal ?? undefined),
    );
    if (!result || typeof result.base64 !== 'string') throw new VkRequestCancelled();
    return new Response(Buffer.from(result.base64, 'base64'), {
      status: 200,
      headers: {
        'content-type': String(result.type),
        'content-length': String(Buffer.byteLength(result.base64, 'base64')),
      },
    });
  };
  const transport: VkPollTransport = {
    async run(listener, signal) {
      const checkpoint = listener.openCheckpoint?.();
      await listener.onGap('startup');
      listener.onReady?.();
      let attempt = 0;
      // Номер разрыва принадлежит потоку VK и переживает замену сокета.
      let gap: number | undefined;
      while (!signal.aborted) {
        let online = false;
        async function status(value: unknown) {
          const row = vkRecord(value);
          if (
            !row ||
            typeof row.connected !== 'boolean' ||
            typeof row.gap !== 'number' ||
            !Number.isSafeInteger(row.gap) ||
            row.gap < 0
          )
            throw Error('gateway_status');
          if (row.gap !== gap) {
            const changed = gap !== undefined;
            // Позиция Long Poll хранится у шлюза. Здесь сохраняется только
            // номер подтверждённого разрыва истории, а не число соединений.
            const marker = 'gateway-gap:' + row.gap;
            if (checkpoint && checkpoint.position !== marker) checkpoint.recordGap(marker);
            online = false;
            if (changed) await listener.onGap('lost_position');
            gap = row.gap;
          }
          if (!row.connected && online) await listener.onGap('transport_error');
          if (row.connected && !online) {
            listener.onResume?.('previous_position');
            await listener.onUpdates([]);
          }
          online = row.connected;
        }
        const socket = connect(options.socket);
        const peer = gatewayPeer(socket, async (operation, data, requestSignal) => {
          if (current !== peer || signal.aborted) throw new VkRequestCancelled();
          if (operation === 'authorize-action') {
            const input = vkRecord(data);
            const token =
              typeof input?.verify === 'string' ? authorizations.get(input.verify) : undefined;
            return (
              !!token &&
              token.target === input?.target &&
              token.generation === input.generation &&
              (await allowed(token.guard))
            );
          }
          if (operation === 'choice') {
            const event = data as ChatChoice;
            const chat = scopeFor(Number(event.chatId.slice(3)));
            if (
              !handler ||
              !extensions?.includes('buttons') ||
              !chat?.allowed ||
              !options.snapshot().ready ||
              event.generation !== chat.generation ||
              requestSignal.aborted
            )
              return false;
            await handler(event);
            return true;
          }
          if (operation === 'authorize') {
            const guard = typeof data === 'string' ? checks.get(data) : undefined;
            return !!guard && (await allowed(guard));
          }
          if (operation === 'pulse') {
            await status(data);
            return options.snapshot();
          }
          if (operation === 'replay') return (await listener.beforeReplay?.()) ?? true;
          if (operation === 'receipt') {
            const row = vkRecord(data);
            return !!checkpoint?.commands?.handled(`vk:${Number(row?.peer)}`, String(row?.id));
          }
          if ((operation !== 'events' && operation !== 'inspect') || !Array.isArray(data))
            throw new VkRequestCancelled();
          const release = await listener.enterPage?.();
          try {
            if (requestSignal.aborted || current !== peer || signal.aborted) return false;
            const events = data.map((raw) => {
              const input = vkRecord(raw);
              if (!input) throw new VkRequestCancelled();
              if (input.message) return routedInput(input.message as VkIncoming);
              return input.control;
            });
            listener.onProgress?.();
            const accepted =
              operation === 'inspect'
                ? await listener.inspect?.(events)
                : await listener.onUpdates(events);
            return { accepted: accepted !== false, status: options.snapshot() };
          } finally {
            release?.();
          }
        });
        signal.addEventListener('abort', peer.close, { once: true });
        try {
          const first = await peer.call(
            'hello',
            {
              community: options.community,
              owner: options.owner,
              role: 'penek',
              actions: actionVersion,
              plan: planVersion,
              birthdays: birthdayVersion,
              moderation: moderationVersion,
            },
            3000,
            signal,
          );
          if (signal.aborted) break;
          const hello = vkRecord(first);
          extensions =
            hello?.actions === actionVersion ? actionCapabilities(hello.extensions) : undefined;
          planEnabled = hello?.plan === planVersion;
          birthdayEnabled = hello?.birthdays === birthdayVersion;
          moderation = hello?.moderation === moderationVersion;
          catalog = actionCatalog(hello?.catalog);
          current = peer;
          await status(first);
          await peer.call('snapshot', options.snapshot(), 2000, signal);
          attempt = 0;
          await peer.closed;
        } catch {
          // Любая ошибка здесь относится к соединению. Сам бот остаётся доступен.
        } finally {
          signal.removeEventListener('abort', peer.close);
          peer.close();
          current = undefined;
          extensions = undefined;
          planEnabled = false;
          birthdayEnabled = false;
          moderation = false;
          if (online && !signal.aborted) await listener.onGap('transport_error');
        }
        if (!signal.aborted)
          await delay(Math.min(5000, 200 * 2 ** Math.min(5, attempt++)), undefined, {
            signal,
          }).catch(() => {});
      }
    },
  };
  return {
    api,
    transport,
    actions,
    birthdays,
    moderate,
    onAction(receive: (event: ChatChoice) => Promise<void>) {
      handler = receive;
    },
    async buttons(peer: number, user: number) {
      return (
        !!extensions?.includes('buttons') &&
        (await remote()
          .call('buttons', { peer, user }, 1200)
          .catch(() => false)) === true
      );
    },
    actionCatalog() {
      return catalog;
    },
    supportsPlan(peer: number) {
      return !!scopeFor(peer)?.allowed && planEnabled && !!extensions?.includes('edit');
    },
    extensions(peer: number) {
      return scopeFor(peer)?.allowed ? (extensions ?? []) : [];
    },
    documentFetch: media,
    photoFetch: media,
    voiceFetch: media,
  };
}
