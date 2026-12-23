import { expect, test, vi } from 'vitest';
import { createContextAuthority } from '../src/core/authorization/context';
import type { ConnectionScope, UserId } from '../src/contracts/index';
import { muteStatus } from '../src/tools/mute-status';
import { createToolRegistry } from '../src/tools/registry';
import { FakeAdapter } from './helpers/fake-adapters';

function setup(group = true) {
  const userId = 'test-a:1',
    chatId = 'test-a:a',
    adapter = new FakeAdapter('test-a');
  const scope = { chatId, generation: 1 } as unknown as ConnectionScope;
  const principal = createContextAuthority('test-a:owner').create({ scope, userId });
  const ctx = {
    chatId,
    userId,
    adapter,
    platform: adapter.platform,
    isAdmin: false,
    authorization: principal,
  } as const;
  const rows = Array.from({ length: 10 }, (_, i) => ({
    user: `test-a:${i + 11}` as UserId,
    revision: 'secret' + i,
    count: i,
    startedAt: 100,
  }));
  const permitted = vi.fn(() => true);
  const read = vi.fn((who: UserId | undefined, offset: number) =>
    rows.filter((r) => !who || who === r.user).slice(offset, offset + 9),
  );
  const tool = muteStatus({
    principal,
    group,
    permitted,
    read,
    resolve: (ref) => (ref === 'mention0' ? 'test-a:11' : undefined),
    names: () => new Map(rows.map((row) => [row.user, { name: 'Женя', sourceId: 21 }])),
  });
  const registry = createToolRegistry([tool], ctx, () => true);
  const run = async (args: object, issued = true) =>
    registry.execute(
      { name: tool.name, id: 'c', arguments: JSON.stringify(args) },
      issued ? await registry.schemas() : [],
    );
  return { run, rows, permitted, read, tool, ctx };
}
test('список порциями, тёзки, ноль, снятие, смена ревизии и устаревший результат', async () => {
  const { run, rows } = setup();
  const first = await run({});
  expect(first.outcome).toBe('success');
  const data = JSON.parse(first.text);
  expect(data.people).toHaveLength(8);
  expect(data.people[0]).toMatchObject({ name: 'Женя', messages: 0 });
  expect(data.people[0].number).not.toBe(data.people[1].number);
  expect(first.text).not.toMatch(/secret|test-a:/u);
  expect(JSON.parse((await run({ offset: data.next })).text).people).toHaveLength(2);
  const person = await run({ ref: 'mention0' });
  expect(JSON.parse(person.text).people).toHaveLength(1);
  expect(person.current?.()).toBe(true);
  rows[0]!.revision = 'new';
  expect(person.current?.()).toBe(false);
  const next = await run({ ref: 'mention0' });
  rows[0]!.count++;
  expect(next.current?.()).toBe(false);
  rows.length = 0;
  expect(JSON.parse((await run({})).text).people).toEqual([]);
});
test('чужая беседа, личка, отозванное разрешение, подмена адресата и невыданная схема', async () => {
  const { run, permitted, read, tool, ctx } = setup();
  expect((await run({ chatId: 'test-a:b' })).outcome).toBe('denied');
  expect((await run({ ref: 'test-a:11' })).outcome).toBe('denied');
  expect((await run({}, false)).outcome).toBe('denied');
  expect(
    (
      await tool.execute(
        {},
        { ...ctx, userId: 'test-a:5' },
        { id: 'c', name: tool.name, arguments: '{}' },
      )
    ).outcome,
  ).toBe('denied');
  expect(read).not.toHaveBeenCalled();
  expect((await setup(false).run({})).outcome).toBe('denied');
  const current = await run({});
  permitted.mockReturnValue(false);
  expect(current.current?.()).toBe(false);
  expect((await run({})).outcome).toBe('denied');
});

test('длинный список помещается частями и не теряет следующего участника', async () => {
  const { tool, ctx } = setup();
  const call = { id: 'r', name: tool.name, arguments: '{}' };
  const reply = await tool.execute({}, ctx, call, (text) => Buffer.byteLength(text) <= 500);
  const { people, next } = JSON.parse(reply.text);
  expect(Buffer.byteLength(reply.text)).toBeLessThanOrEqual(500);
  expect(people.length).toBeGreaterThan(0);
  expect(next).toBe(people.length);
  const following = await tool.execute({ offset: next }, ctx, call);
  expect(JSON.parse(following.text).people[0].messages).toBe(next);
  const none = await tool.execute({}, ctx, call, () => false);
  expect(none.budgetExhausted).toBe(true);
  expect(none.outcome).toBe('failed');
});
