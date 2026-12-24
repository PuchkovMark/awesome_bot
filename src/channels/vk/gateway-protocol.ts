import type { ActionCapability } from '../../contracts/actions';
import type { Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { VkApiError } from './api';
import { vkRecord } from './normalize';
import type { VkIncoming } from './normalize';
import { VkRequestCancelled } from './rate-limit';

export const gatewayVersion = 1;
// Расширение согласуется отдельно. Получатель версии 1 не обязан знать о нём.
export const actionVersion = 1;
export const planVersion = 1;
export const birthdayVersion = 1;
export const moderationVersion = 1;
const extensions: readonly ActionCapability[] = [
  'buttons',
  'edit',
  'reaction',
  'sticker',
  'pin',
  'map',
  'mixedAttachments',
];
export function actionCapabilities(input: unknown) {
  return extensions.filter((cap) => Array.isArray(input) && input.includes(cap));
}
export interface ActionCatalog {
  reactionChoices: readonly { id: number; label: string }[];
  stickerChoices: readonly { id: number; label: string }[];
}
export function actionCatalog(raw: unknown): ActionCatalog {
  const options = vkRecord(raw);
  const clean = (values: unknown) => {
    const choices = new Map<number, string>();
    if (Array.isArray(values))
      for (const value of values.slice(0, 32)) {
        const option = vkRecord(value);
        if (
          typeof option?.id === 'number' &&
          Number.isSafeInteger(option.id) &&
          option.id > 0 &&
          typeof option.label === 'string' &&
          option.label.trim() &&
          option.label.length <= 40 &&
          !/\p{Cc}/u.test(option.label)
        )
          choices.set(option.id, option.label);
      }
    return Array.from(choices, ([id, label]) => ({ id, label }));
  };
  return {
    reactionChoices: clean(options?.reactionChoices),
    stickerChoices: clean(options?.stickerChoices),
  };
}
export function gatewayExtensions(value: string | undefined) {
  const names = value?.split(',').map((s) => s.trim()) ?? [];
  const variants = (kind: string) =>
    names
      .filter((entry) => entry.startsWith(kind + ':'))
      .map((entry) => {
        const [id, label] = entry.slice(kind.length + 1).split('=');
        return { id: Number(id), label };
      });
  const catalog = actionCatalog({
    reactionChoices: variants('reaction'),
    stickerChoices: variants('sticker'),
  });
  const actions = actionCapabilities(names).filter(
    (name) => name !== 'reaction' && name !== 'sticker',
  ) as ActionCapability[];
  if (catalog.reactionChoices.length) actions.push('reaction');
  if (catalog.stickerChoices.length) actions.push('sticker');
  return { actions, catalog };
}
const maxFrame = 34 * 1024 * 1024;
const slots = 64;
const ownerInput = Symbol('gateway-input');
export function routedInput(message: VkIncoming) {
  return { [ownerInput]: message };
}
export function routedMessage(update: unknown) {
  return (update as ReturnType<typeof routedInput> | null)?.[ownerInput];
}

export type GatewayHandler = (
  operation: string,
  data: unknown,
  signal: AbortSignal,
) => unknown | Promise<unknown>;
export interface GatewayPeer {
  call(
    operation: string,
    data?: unknown,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<unknown>;
  close(): void;
  readonly closed: Promise<void>;
}

// Сокет выделен одной паре сервисов. При разрыве вызовы не переносятся в новое соединение.
export function gatewayPeer(socket: Socket, handle: GatewayHandler): GatewayPeer {
  const ended = Promise.withResolvers<void>();
  const pending = new Map<string, ReturnType<typeof Promise.withResolvers<unknown>>>();
  const running = new Map<string, AbortController>();
  let buffer = '';
  let finished = false;
  function close() {
    if (finished) return;
    finished = true;
    socket.destroy();
    for (const p of pending.values()) p.reject(new Error('gateway_disconnected'));
    for (const task of running.values()) task.abort();
    ended.resolve();
  }
  function write(payload: object) {
    const line = JSON.stringify({ version: gatewayVersion, ...payload }) + '\n';
    if (
      socket.destroyed ||
      Buffer.byteLength(line) > maxFrame ||
      socket.writableLength > maxFrame
    ) {
      close();
      throw new Error('gateway_frame');
    }
    socket.write(line);
  }
  async function receive(line: string) {
    if (Buffer.byteLength(line) > maxFrame) return close();
    const packet = vkRecord(JSON.parse(line));
    if (
      !packet ||
      packet.version !== gatewayVersion ||
      typeof packet.id !== 'string' ||
      packet.id.length !== 36
    )
      return close();
    const { id, operation, data, timeoutMs, expires } = packet;
    if (packet.kind === 'cancel') {
      running.get(id)?.abort();
      return;
    }
    if (packet.kind === 'result') {
      const task = pending.get(id);
      if (packet.ok === true) task?.resolve(data);
      else
        task?.reject(
          packet.cancelled === true
            ? new VkRequestCancelled()
            : new VkApiError(typeof packet.code === 'number' ? packet.code : undefined),
        );
      return;
    }
    if (
      packet.kind !== 'request' ||
      typeof operation !== 'string' ||
      typeof timeoutMs !== 'number' ||
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs <= 0 ||
      timeoutMs > 60000 ||
      typeof expires !== 'number' ||
      !Number.isSafeInteger(expires) ||
      expires <= Date.now() ||
      running.size >= slots ||
      running.has(id)
    )
      return close();
    const controller = new AbortController();
    running.set(id, controller);
    const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, expires - Date.now()));
    let reply;
    try {
      const result = await handle(operation, data, controller.signal);
      reply = { ok: true, data: result };
    } catch (error) {
      reply = {
        ok: false,
        cancelled: error instanceof VkRequestCancelled,
        code: error instanceof VkApiError ? error.code : undefined,
      };
    } finally {
      clearTimeout(timer);
      running.delete(id);
    }
    if (!finished) write({ kind: 'result', id, ...reply });
  }
  socket.on('error', close).on('close', close);
  socket.setEncoding('utf8').on('data', (text: string) => {
    buffer += text;
    let pos;
    while (!finished && (pos = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, pos);
      buffer = buffer.slice(pos + 1);
      void receive(line).catch(close);
    }
    if (buffer.length > maxFrame) close();
  });
  return {
    closed: ended.promise,
    close,
    async call(operation, data, timeoutMs = 10000, signal) {
      if (finished || pending.size >= slots || signal?.aborted) throw new VkRequestCancelled();
      const id = randomUUID();
      const task = Promise.withResolvers<unknown>();
      const cancel = () => {
        task.reject(new Error('gateway_timeout'));
        if (!finished && !socket.destroyed)
          socket.write(JSON.stringify({ version: gatewayVersion, id, kind: 'cancel' }) + '\n');
      };
      const timer = setTimeout(cancel, timeoutMs);
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        write({ kind: 'request', id, operation, timeoutMs, expires: Date.now() + timeoutMs, data });
        pending.set(id, task);
        return await task.promise;
      } finally {
        pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
      }
    },
  };
}
