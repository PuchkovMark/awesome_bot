import { test, expect, vi } from 'vitest';
import type { ToolContext } from '../src/contracts/index';
import { authorizationFixture } from './helpers/authorization-fixture';
import { scopeForService } from './helpers/connection-scope';
import { FakeAdapter } from './helpers/fake-adapters';
import { createToolRegistry, type RuntimeTool } from '../src/tools/registry';
import { recapTools } from '../src/tools/recap';

test('выбор пересказа требует текущего автора, выдачи инструмента и одной корректной формы периода', async () => {
  const f = await authorizationFixture();
  try {
    const platform = 'test-a',
      adapter = new FakeAdapter(platform),
      chatId = 'test-a:one',
      userId = 'test-a:actor';
    const scope = scopeForService(f.service, chatId);
    const principal = f.service.context({ scope, userId });
    const ctx: ToolContext = {
      platform,
      adapter,
      chatId,
      userId,
      authorization: principal,
      isAdmin: false,
    };
    const timezone = 'Europe/Moscow',
      timestamp = Date.UTC(2026, 10, 30, 10, 54);
    const tools = recapTools({ timestamp, timezone, known: {} }, principal);
    let active = true;
    const registry = createToolRegistry(tools, ctx, () => active);
    const issued = await registry.schemas();
    const choose = (args: object) =>
      registry.execute(
        { id: 'select', name: 'chat_recap', arguments: JSON.stringify(args) },
        issued,
      );
    const from = '2026-11-30T11:54:00+03:00',
      to = '2026-11-30T13:54:00+03:00';
    const expected = {
      kind: 'period',
      period: { from: timestamp - 7_200_000, to: timestamp, timezone },
    };
    expect((await choose({ from, to })).recapAction).toEqual(expected);
    expect((await choose({ minutes: 120 })).recapAction).toEqual(expected);
    for (const args of [
      {},
      { from },
      { from: to, to: from },
      { minutes: 0 },
      { minutes: 1.5 },
      { minutes: 120, to },
      { minutes: Number.MAX_SAFE_INTEGER },
      { from: '2026-11-30T11:54', to },
      { minutes: 120, chatId: 'other' },
    ])
      expect((await choose(args)).recapAction).toBeUndefined();
    const call = { id: 'test', name: 'clarify_recap', arguments: '{"question":"До какого дня?"}' };
    expect((await registry.execute(call, [])).outcome).toBe('denied');
    const other = createToolRegistry(
      tools,
      {
        ...ctx,
        userId: 'test-a:second',
        authorization: f.service.context({ scope, userId: 'test-a:second' }),
      },
      () => true,
    );
    expect((await other.execute(call, await other.schemas())).outcome).toBe('denied');
    active = false;
    expect((await choose({ minutes: 120 })).outcome).toBe('denied');
  } finally {
    await f.close();
  }
});

test.each(['test-a', 'test-b'] as const)(
  'реестр использует платформу, выданные схемы и свежие возможности %s',
  async (platform) => {
    const f = await authorizationFixture();
    try {
      const adapter = new FakeAdapter(platform),
        chatId = `${platform}:one` as const,
        userId = `${platform}:actor` as const;
      const ctx: ToolContext = {
        platform,
        chatId,
        userId,
        adapter,
        isAdmin: true,
        authorization: f.service.context({ scope: scopeForService(f.service, chatId), userId }),
      };
      const execute = vi.fn(async () => ({ text: 'факт' }));
      const base: RuntimeTool = {
        name: 'common',
        description: 'прочитать',
        parameters: {
          type: 'object',
          properties: { query: { type: 'string' } },
          required: ['query'],
        },
        access: 'read',
        execute,
      };
      const r = createToolRegistry(
        [
          base,
          { ...base, name: 'a_only', platforms: ['test-a'] },
          { ...base, name: 'typing', requiredCapabilities: ['typing'] },
          { ...base, name: 'unknown', requiredCapabilities: ['adminInfo'] },
          { ...base, name: 'none', platforms: [] },
          { ...base, name: 'write', access: 'write' },
        ],
        ctx,
        () => true,
      );
      const issued = await r.schemas();
      expect(issued.map((t) => t.name)).toEqual(
        platform === 'test-a' ? ['common', 'a_only', 'typing', 'write'] : ['common', 'write'],
      );
      const call = (name: string, parameters: string, offer = issued) =>
        r.execute({ id: 't', name, arguments: parameters }, offer);
      const shape = {
        error: 'invalid_arguments',
        operation: 'common',
        fields: ['query'],
        allowed: ['query'],
      };
      for (const args of ['bad', '{"query":2}', '{}']) {
        expect(await call('common', args)).toEqual({
          outcome: 'denied',
          rejection: 'invalid_arguments',
          text: JSON.stringify(shape),
        });
      }
      expect(JSON.parse((await call('common', '{"chatId":"foreign"}')).text)).toEqual({
        error: 'tool_denied',
      });
      expect(JSON.parse((await call('common', '{}', [])).text)).toEqual({ error: 'tool_denied' });
      expect((await call('common', '{"query":"q"}', [])).outcome).toBe('denied');
      expect((await call('write', '{"query":"q"}')).outcome).toBe('denied');
      const old = await adapter.capabilities({ chatId });
      vi.spyOn(adapter, 'capabilities').mockResolvedValue({
        ...old,
        support: { ...old.support, typing: 'unknown' },
      });
      expect((await call('typing', '{"query":"q"}')).outcome).toBe('denied');
      expect(execute).not.toHaveBeenCalled();
      expect((await call('common', '{"query":"q"}')).outcome).toBe('success');
      expect(execute).toHaveBeenCalledTimes(1);
      expect(() => createToolRegistry([base, base], ctx, () => true)).toThrow();
    } finally {
      await f.close();
    }
  },
);

test('учёт срабатывает только на фактическом вызове выданного инструмента без аргументов', async () => {
  const f = await authorizationFixture();
  try {
    const adapter = new FakeAdapter('test-a'),
      scope = scopeForService(f.service, 'test-a:one'),
      userId = 'test-a:actor';
    const ctx: ToolContext = {
      adapter,
      userId,
      chatId: scope.chatId,
      platform: adapter.platform,
      authorization: f.service.context({ scope, userId }),
      isAdmin: false,
    };
    const run = vi.fn(async () => ({ text: 'скрытый результат' }));
    const registry = createToolRegistry(
      [
        {
          name: 'test_read',
          description: 'чтение',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          access: 'read',
          execute: run,
        },
      ],
      ctx,
      () => true,
    );
    const call = { id: 'argument', name: 'test_read', arguments: '{}' };
    const finish = vi.fn(),
      begin = vi.fn(() => finish);
    const issued = await registry.schemas();
    await registry.execute(call, [], false, undefined, undefined, begin);
    await registry.execute(
      { ...call, arguments: '{"chatId":"чужой"}' },
      issued,
      false,
      undefined,
      undefined,
      begin,
    );
    expect(begin).not.toHaveBeenCalled();
    await registry.execute(call, issued, false, undefined, undefined, begin);
    run.mockRejectedValueOnce(Error('закрытая ошибка'));
    await registry.execute(call, issued, false, undefined, undefined, begin);
    expect(begin.mock.calls).toEqual([['test_read'], ['test_read']]);
    expect(finish.mock.calls).toEqual([['success'], ['failed']]);
  } finally {
    await f.close();
  }
});
