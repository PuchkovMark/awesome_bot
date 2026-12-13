import { lstat, unlink } from 'node:fs/promises';
import { connect } from 'node:net';
import { once } from 'node:events';

export async function removeStaleSocket(path: string) {
  const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!existing) return;
  if (!existing.isSocket()) throw new Error('service_path_occupied');
  const probe = connect(path);
  probe.setTimeout(1000, () => probe.destroy(Error('service_socket_in_use')));
  const [error] = await Promise.race([
    once(probe, 'connect').then(() => [undefined]),
    once(probe, 'error'),
  ])
    .catch((error: NodeJS.ErrnoException) => [error])
    .finally(() => probe.destroy());
  if (error?.code !== 'ECONNREFUSED') throw new Error('service_socket_in_use');
  const current = await lstat(path);
  if (current.ino !== existing.ino || current.dev !== existing.dev)
    throw new Error('service_socket_changed');
  await unlink(path);
}
