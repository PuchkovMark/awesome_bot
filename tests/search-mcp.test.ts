import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { runCode } from '../src/tools/code-mode';
import { experiment, type Grant } from './fixtures/search-mcp/experimental-mcp';
import { sampleAnswer } from './fixtures/search-mcp/group-experiments';

const address = 'https://spontanno.space/mcp';
const request: Grant = {
  service: 'events',
  name: 'search_events',
  args: { city: 'Москва' },
  urls: [address],
};
const resolve = async () => [{ address: '93.184.216.34', family: 4 }];
const sample = {
  signal: new AbortController().signal,
  remainingMs: 28000,
  current: () => true,
  grants: [request],
  resolve,
  transport: async () => ({
    kind: 'ok' as const,
    type: 'application/json',
    body: Buffer.from('[]'),
    url: address,
  }),
};

test('проверяет выданную операцию и аргументы до сети, отзыв сразу запрещает чтение и ответ', async () => {
  let current = true;
  const transport = vi.fn(sample.transport);
  const blocked = { ...request, name: 'create_shortlist' };
  const lab = experiment({
    ...sample,
    transport,
    grants: [request, blocked],
    current: () => current,
  });
  const invoke = vi.fn(async () => true);
  for (const attempt of [
    blocked,
    { ...request, args: { ...request.args, files: ['private'] } },
    { ...request, service: 'weather' as const },
  ]) {
    await expect(lab.call(attempt, invoke)).resolves.toEqual({ status: 'denied' });
  }
  expect(invoke).not.toHaveBeenCalled();
  const later = Promise.withResolvers<boolean>();
  const result = lab.call(request, async () => later.promise);
  current = false;
  later.resolve(true);
  await expect(result).resolves.toEqual({ status: 'denied' });
  await expect(lab.call(request, async (read) => read(address))).resolves.toEqual({
    status: 'denied',
  });
  expect(transport).not.toHaveBeenCalled();
});

test('нельзя изменить назначение даже при разрешённой операции или повторном разрешении DNS', async () => {
  const transport = vi.fn(sample.transport);
  const lab = experiment({ ...sample, transport });
  for (const target of [
    'https://127.0.0.1/',
    'https://spontanno.space/other',
    address + '?query=secret',
    address.replace('https', 'http'),
  ]) {
    await expect(lab.call(request, async (read) => read(target))).resolves.toEqual({
      status: 'denied',
    });
  }
  expect(transport).not.toHaveBeenCalled();
  for (const location of ['https://inside.example/', 'https://other.example/']) {
    const follow = vi.fn(async () => ({ kind: 'redirect' as const, location }));
    const lookup = vi.fn(async (host: string) => [
      { address: host === 'inside.example' ? '10.0.0.1' : '93.184.216.34', family: 4 },
    ]);
    const session = experiment({ ...sample, transport: follow, resolve: lookup });
    const answer = await session.call(request, async (read) => read(address));
    // Запрет перехода должен сработать ещё до разрешения адреса второго хоста.
    expect(answer.status).toBe('limit');
    expect(lookup.mock.calls).toEqual([[new URL(address).hostname]]);
    expect(follow).toHaveBeenCalledTimes(1);
  }
  const changed = experiment({
    ...sample,
    transport,
    resolve: async () => [{ address: '10.0.0.1', family: 4 }],
  });
  await expect(changed.call(request, async (read) => read(address))).resolves.toEqual({
    status: 'denied',
  });
  expect(transport).not.toHaveBeenCalled();
});

test('один вызов не позволяет сделать больше 24 чтений, общий предел шесть раундов', async () => {
  const transport = vi.fn(sample.transport);
  const lab = experiment({ ...sample, transport });
  const result = await lab.call(request, async (read) => {
    for (let i = 0; i < 25; i++) await read(address);
  });
  expect(result).toEqual({ status: 'limit' });
  expect(transport).toHaveBeenCalledTimes(24);
  expect(lab.diagnostics).toEqual([
    { service: 'events', name: 'search_events', status: 'limit', reads: 24 },
  ]);
  const second = experiment(sample);
  for (let i = 0; i < 6; i++)
    expect((await second.call(request, async () => [])).status).toBe('ok');
  await expect(second.call(request, async () => [])).resolves.toEqual({ status: 'limit' });
});

test('закрывает зависание, прерванную операцию и поздние чтения, удаляет текст из ошибок', async () => {
  const expired = experiment({ ...sample, remainingMs: 0 });
  const attempt = vi.fn(async () => true);
  await expect(expired.call(request, attempt)).resolves.toEqual({ status: 'timeout' });
  expect(attempt).not.toHaveBeenCalled();
  const timed = experiment({ ...sample, remainingMs: 10 });
  const hang = async () => new Promise<never>(() => {});
  await expect(timed.call(request, hang)).resolves.toEqual({ status: 'timeout' });
  const controller = new AbortController();
  const transport = vi.fn(sample.transport);
  const session = experiment({ ...sample, transport, signal: controller.signal });
  const failed = await session.call(request, async () => {
    throw Error('Москва SECRET_TOKEN');
  });
  expect(failed).toEqual({ status: 'unavailable' });
  expect(JSON.stringify(session.diagnostics)).not.toMatch(/Москва|SECRET_TOKEN/u);
  const late = Promise.withResolvers<() => Promise<Buffer>>();
  const task = session.call(request, async (read) => {
    late.resolve(() => read(address));
    return hang();
  });
  controller.abort();
  await expect(task).resolves.toEqual({ status: 'cancelled' });
  await expect((await late.promise)()).rejects.toBe('denied');
  expect(transport).not.toHaveBeenCalled();
});

test('14 ответов проходят Code Mode после отбора полей. Несокращённые размеры воспроизводим без хранения чужих текстов', async () => {
  const sizes = readFileSync(
    new URL('../docs/research/185-penek-search/payloads.csv', import.meta.url),
    'utf8',
  )
    .trim()
    .split('\n')
    .slice(1);
  const signal = new AbortController().signal;
  const read = async (answer: string) =>
    runCode('return await callTool("web_search")', signal, async () => answer);
  let passed = 0,
    full = 0;
  for (const row of sizes) {
    const [name, bytes, accepted] = row.split(',');
    const brief = sampleAnswer(name!);
    const padding =
      Number(bytes) - Buffer.byteLength(JSON.stringify({ ...brief, description: '' }));
    const raw = JSON.stringify({ ...brief, description: 'x'.repeat(padding) });
    expect(Buffer.byteLength(raw)).toBe(Number(bytes));
    const ok = await read(raw);
    expect(Boolean(ok)).toBe(accepted === '1');
    full += Number(Boolean(ok));
    const sent = JSON.stringify(brief);
    const output = await read(sent);
    expect(output).toBe(sent);
    expect(output).toContain('https://');
    expect(output).toContain('partial');
    passed++;
  }
  expect({ full, passed }).toEqual({ full: 10, passed: 14 });
}, 30000);
