import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

const command = new AsyncLocalStorage<{ key: string; parts: Map<string, number> }>();

export function withVkCommandDelivery<T>(
  group: number,
  sender: number,
  cmid: number,
  run: () => T,
): T {
  return command.run({ key: `${group}/${sender}/${cmid}`, parts: new Map() }, run);
}

/** VK узнаёт повтор каждой части, даже если процесс остановился до записи квитанции команды. */
export function vkCommandSendId(destination: string | number): number | undefined {
  const current = command.getStore();
  if (!current) return undefined;
  const peer = String(destination);
  const part = current.parts.get(peer) ?? 0;
  current.parts.set(peer, part + 1);
  const digest = createHash('sha256').update(`vk-command/${current.key}/${peer}/${part}`).digest();
  return 1 + (digest.readUInt32BE(0) % 0x7fffffff);
}
