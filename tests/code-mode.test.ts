import { expect, test, vi } from 'vitest';
import { codeModeTools, runCode } from '../src/tools/code-mode';
import { readingReferences } from '../src/tools/reading-references';
import { participantTools } from '../src/tools/participants';
import type { ToolContext, UserId } from '../src/contracts/index';

test('только ограничитель QuickJS подтверждает истечение времени вычисления', async () => {
  const signal = new AbortController().signal;
  const read = vi.fn();
  const [, run] = codeModeTools({
    initial: [{ name: 'history_read', description: '', parameters: { type: 'object' } }],
    current: () => true,
    schemas: async () => [],
    signal: () => signal,
    execute: read,
  });
  const check = (code: string) =>
    run!.execute({ code, finish: true }, {} as ToolContext, {
      id: 'check',
      name: 'run_code',
      arguments: '{}',
    });
  const invalid = await check('throw Error("compute_limit PRIVATE")');
  expect(invalid).toEqual({ outcome: 'failed', text: '{"error":"code_failed"}' });
  const timed = await check('while(true) {}');
  expect(timed.outcome).toBe('failed');
  expect(timed.readyForAnswer).toBeUndefined();
  expect(JSON.parse(timed.text)).toEqual({
    error: 'code_failed',
    reason: 'compute_limit',
    next: expect.stringContaining('проще'),
  });
  expect(read).not.toHaveBeenCalled();
}, 8000);

test('изолированный JavaScript последовательно запрашивает два чтения', async () => {
  const read = vi.fn(async (name: string, args: string) =>
    JSON.stringify(name === 'author' ? { ref: 'local' } : JSON.parse(args)),
  );
  const result = await runCode(
    'const person = await callTool("author"); return await callTool("history", person);',
    new AbortController().signal,
    read,
  );
  expect(read.mock.calls.map(([name, args]) => [name, args])).toEqual([
    ['author', '{}'],
    ['history', '{"ref":"local"}'],
  ]);
  expect(result).toBe('{"ref":"local"}');
});

test('Promise.all планирует чтения, хост выполняет каждое после предыдущего', async () => {
  const started: string[] = [];
  const first = Promise.withResolvers<string>();
  const entered = Promise.withResolvers<void>();
  const running = runCode(
    'return await Promise.all([callTool("first"), callTool("second")]);',
    new AbortController().signal,
    async (name) => {
      started.push(name);
      if (name === 'first') {
        entered.resolve();
        return first.promise;
      }
      return '2';
    },
  );
  await entered.promise;
  expect(started).toEqual(['first']);
  first.resolve('1');
  await expect(running).resolves.toBe('[1,2]');
  expect(started).toEqual(['first', 'second']);
});

test('у гостя нет порта Node и доступа к сети', async () => {
  const read = vi.fn();
  await expect(
    runCode(
      'return [typeof process, typeof require, typeof fetch, typeof Worker];',
      new AbortController().signal,
      read,
    ),
  ).resolves.toBe('["undefined","undefined","undefined","undefined"]');
  expect(read).not.toHaveBeenCalled();
});

test('тайм-аут и отмена закрывают исполнитель, позднее чтение игнорируется', async () => {
  const read = vi.fn();
  await expect(
    runCode('while (true) {}', new AbortController().signal, read, 180),
  ).resolves.toBeUndefined();
  const controller = new AbortController();
  const entered = Promise.withResolvers<void>();
  const result = Promise.withResolvers<string>();
  const pending = runCode('return await callTool("read");', controller.signal, () => {
    entered.resolve();
    return result.promise;
  });
  await entered.promise;
  controller.abort();
  result.resolve('{"late":true}');
  await expect(pending).resolves.toBeUndefined();
});

test('ссылки переиспользуются только в исходном обращении', () => {
  const first = readingReferences<number>();
  const next = readingReferences<number>();
  const ref = first.issue(7);
  expect(first.issue(7)).toBe(ref);
  expect(first.resolve(ref)).toBe(7);
  expect(next.issue(7)).not.toBe(ref);
  expect(next.resolve(ref)).toBeUndefined();
});

test('совпадения имени остаются неоднозначными даже при одной строке выдачи', async () => {
  const refs = readingReferences<UserId>();
  const people = participantTools(
    () => ({
      complete: true,
      members: ['vk:1', 'vk:2'].map((user, index) => ({
        user: user as UserId,
        name: index ? 'Артем Речной' : 'Артём Лесной',
        present: true,
        interests: [],
        sourceIds: [],
      })),
    }),
    new Map(),
    () => true,
    refs.issue,
  );
  const search = people.definitions.find((item) => item.name === 'participant_search')!;
  const result = JSON.parse(
    (
      await search.execute({ query: 'Артёма', limit: 1 }, {} as ToolContext, {
        id: 'search',
        name: search.name,
        arguments: '{}',
      })
    ).text,
  );
  expect(result.participants).toHaveLength(1);
  expect(result.clarify).toContain('упомянуть');
  expect(people.resolve(result.participants[0].ref)).toBeUndefined();
});

test('ограничивает размер результата и очередь задач гостевой среды', async () => {
  const signal = new AbortController().signal;
  const read = vi.fn();
  await expect(runCode('return "a".repeat(9000);', signal, read)).resolves.toBeUndefined();
  await expect(
    runCode('const more = () => Promise.resolve().then(more); return more();', signal, read),
  ).resolves.toBeUndefined();
});
