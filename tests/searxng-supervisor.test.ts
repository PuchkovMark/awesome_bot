import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { superviseSearch } from '../src/app/searxng-supervisor';

function processStub() {
  const events = new EventEmitter();
  return Object.assign(events, {
    kill: vi.fn((_signal?: NodeJS.Signals | number) => events.emit('exit', 0)),
  });
}
test('при выключенном поиске процесс не создаётся', () => {
  const launch = vi.fn(() => processStub());
  expect(superviseSearch({ enabled: false, launch })).toBeUndefined();
  expect(launch).not.toHaveBeenCalled();
});

test('искатель переживает сбой запуска, падение и недоступность проверки, после закрытия каталоги очищены', async () => {
  const dirs: string[] = [];
  const children: ReturnType<typeof processStub>[] = [];
  let healthy = true;
  const search = superviseSearch({
    enabled: true,
    checkMs: 10,
    retryMs: 5,
    launch(dir) {
      dirs.push(dir);
      if (dirs.length === 1) throw Error('unavailable');
      const child = processStub();
      children.push(child);
      return child;
    },
    probe: async () => healthy,
  })!;
  try {
    await vi.waitFor(() => expect(search.ready()).toBe(true));
    expect(dirs).toHaveLength(2);
    expect(existsSync(dirs[0]!)).toBe(false);
    children[0]!.emit('exit', 1);
    await vi.waitFor(() => expect(children).toHaveLength(2));
    healthy = false;
    await vi.waitFor(() => expect(children[1]!.kill).toHaveBeenCalledWith('SIGTERM'));
    healthy = true;
    await vi.waitFor(() => expect(search.ready()).toBe(true));
    expect(children.length).toBeGreaterThanOrEqual(3);
  } finally {
    await search.close();
    await search.close();
  }
  expect(search.ready()).toBe(false);
  expect(dirs.some((dir) => existsSync(dir))).toBe(false);
  expect(children.at(-1)!.kill).toHaveBeenCalledWith('SIGTERM');
});

test('отсутствующий исполняемый файл и остановка во время ожидания не блокируют бота', async () => {
  const launch = vi.fn(() => {
    const child = processStub();
    queueMicrotask(() => child.emit('error', Error('ENOENT')));
    return child;
  });
  const search = superviseSearch({ enabled: true, launch, retryMs: 30000 })!;
  await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
  await search.close();
  expect(search.ready()).toBe(false);
  expect(launch).toHaveBeenCalledTimes(1);
});
