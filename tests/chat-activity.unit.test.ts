import { expect, test, vi } from 'vitest';
import { createContextAuthority } from '../src/core/authorization/context';
import { createToolRegistry } from '../src/tools/registry';
import { chatActivity } from '../src/tools/chat-activity';
import type { ConnectionScope } from '../src/contracts/index';
import type { ActivityQuery } from '../src/contracts/tool-activity';
import { FakeAdapter } from './helpers/fake-adapters';

function setup() {
  const scope = { chatId: 'test-a:group', generation: 1 } as unknown as ConnectionScope;
  const userId = 'test-a:1';
  const principal = createContextAuthority('test-a:owner').create({ scope, userId });
  const adapter = new FakeAdapter('test-a');
  const allowed = vi.fn(() => true);
  let amount = 1;
  const read = vi.fn((q: ActivityQuery) => ({
    data:
      q.view === 'events'
        ? {
            events: Array.from({ length: 8 }, (_, i) => ({
              name: 'Участник с именем ' + (i + q.offset),
            })),
            next: 8 + q.offset,
          }
        : { totals: [['main/test', amount]] },
    subjects: [],
    sources: [],
  }));
  const limits = vi.fn(() => ({ sample: 'из этого чата' }));
  const tool = chatActivity({
    principal,
    at: Date.parse('2026-12-22T00:15:00+03:00'),
    timezone: 'Europe/Moscow',
    reply: '6',
    permitted: allowed,
    resolve: (ref) => (ref === 'current' ? userId : undefined),
    read,
    limits,
  });
  const context = {
    chatId: scope.chatId,
    userId,
    platform: adapter.platform,
    adapter,
    isAdmin: false,
    authorization: principal,
  } as const;
  const registry = createToolRegistry([tool], context, () => true);
  const call = async (args: object, limit = 4096) =>
    registry.execute(
      { id: 't', name: tool.name, arguments: JSON.stringify(args) },
      await registry.schemas(),
      true,
      (text) => Buffer.byteLength(text) <= limit,
    );
  return {
    call,
    read,
    limits,
    allowed,
    mutate() {
      amount++;
    },
  };
}

test('сутки Москвы, скользящий период, точные границы, ссылка и устаревший итог', async () => {
  const { call, read, mutate } = setup();
  const answer = await call({
    view: 'summary',
    kind: 'images',
    period: 'yesterday',
    thread: true,
    ref: 'current',
  });
  expect(answer.current?.()).toBe(true);
  expect(read.mock.calls[0]?.[0]).toMatchObject({
    from: Date.parse('2026-12-20T21:00Z'),
    through: Date.parse('2026-12-21T21:00Z') - 1,
    reply: '6',
    user: 'test-a:1',
  });
  await call({ period: 'today' });
  expect(read.mock.lastCall?.[0].from).toBe(Date.parse('2026-12-21T21:00Z'));
  await call({});
  expect(read.mock.lastCall?.[0].from).toBe(Date.parse('2026-12-14T21:15Z') + 1);
  await call({ period: 'last_24h' });
  expect(read.mock.lastCall?.[0].from).toBe(Date.parse('2026-12-20T21:15Z') + 1);
  await call({ from: '2026-12-21T08:00+03:00', to: '2026-12-21T09:00+03:00' });
  expect(read.mock.lastCall?.[0].through).toBe(Date.parse('2026-12-21T06:00Z') - 1);
  mutate();
  expect(answer.current?.()).toBe(false);
});
test('ограничения и запрет подмены, короткая порция и отзыв', async () => {
  const { call, read, limits, allowed } = setup();
  expect((await call({ chatId: 'test-a:b' })).outcome).toBe('denied');
  expect((await call({ ref: 'test-a:3' })).outcome).toBe('denied');
  expect((await call({ from: 'вчера' })).text).toContain('Уточни');
  const result = await call({ view: 'limits' });
  expect(limits).toHaveBeenCalledWith('test-a:1');
  expect(read).not.toHaveBeenCalled();
  const { next, events } = JSON.parse((await call({ view: 'events' }, 180)).text);
  expect(next).toBe(events.length);
  expect(next).toBeGreaterThan(0);
  expect(next).toBeLessThan(8);
  expect((await call({ view: 'events', offset: next })).text).toContain('именем ' + next);
  allowed.mockReturnValue(false);
  expect(result.current?.()).toBe(false);
  expect((await call({})).outcome).toBe('denied');
});
