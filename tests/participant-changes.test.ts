import { expect, test, vi } from 'vitest';
import { authorizationFixture } from './helpers/authorization-fixture';
import { FakeAdapter } from './helpers/fake-adapters';
import { scopeForService } from './helpers/connection-scope';
import { createToolRegistry } from '../src/tools/registry';
import { participantChanges } from '../src/tools/participant-changes';
import { participantRegistryStore } from '../src/storage/participant-registry';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { eraseParticipantActivity } from '../src/storage/participant-activity-store';
import type { UserId, MembershipEvent } from '../src/contracts/index';

async function setup() {
  const f = await authorizationFixture();
  const adapter = new FakeAdapter('test-a');
  const userId = 'test-a:1' as const,
    scope = scopeForService(f.service, 'test-a:one');
  const at = Date.now() + 1000;
  const principal = f.service.context({ scope, userId });
  const context = {
    chatId: scope.chatId,
    userId,
    adapter,
    platform: adapter.platform,
    isAdmin: false as const,
    authorization: principal,
  };
  const store = participantRegistryStore(f.storage);
  let permitted = true;
  const tool = (group = true) =>
    participantChanges({
      principal,
      group,
      at,
      timezone: 'UTC',
      permitted: () => permitted,
      read: (q) => store.movements(scope, q),
    });
  const registry = createToolRegistry([tool()], context, () => true);
  const call = { id: 'a', name: 'participant_changes', arguments: '{}' };
  const run = async (args: object) =>
    registry.execute({ ...call, arguments: JSON.stringify(args) }, await registry.schemas());
  let n = 0;
  const event = (subjectId: UserId, change: MembershipEvent['change']) =>
    store.observe(
      scope,
      {
        kind: 'membership',
        chatId: scope.chatId,
        subjectId,
        actorId: userId,
        change,
        timestamp: at - 100 + ++n,
      },
      'test' + n,
    );
  event('test-a:2', 'left');
  event('test-a:2', 'joined');
  event('test-a:2', 'left');
  event('test-a:3', 'removed');
  event('test-a:4', 'joined');
  return {
    ...f,
    at,
    scope,
    tool,
    call,
    context,
    adapter,
    run,
    disable() {
      permitted = false;
    },
    erase() {
      lifecycleBackend(f.storage).transaction(scope, (db) =>
        eraseParticipantActivity(db, scope, 'test-a:2'),
      );
    },
  };
}
const args = { subject: 'changes', period: 'last_24h' };
test('сводка без сетевого вызова, отказ при подмене и в личке', async () => {
  const f = await setup();
  try {
    const answer = await f.run(args);
    expect(JSON.parse(answer.text)).toMatchObject({
      total: { joined: 2, departed: 3, voluntary: 2, removed: 1, net: -1, departedPeople: 2 },
    });
    expect(answer.subjectIds).toEqual([]);
    expect(f.adapter.nameRequests).toEqual([]);
    expect(f.adapter.capabilityRequests).toEqual([]);
    expect(JSON.parse((await f.run({ subject: 'size' })).text)).toMatchObject({
      people: null,
      checkedAt: null,
    });
    expect(JSON.parse((await f.run({ ...args, period: 'когда-то' })).text)).toHaveProperty(
      'clarify',
    );
    for (const invalid of [
      { chatId: 'test-a:two' },
      { userId: 'test-a:3' },
      { generation: 2 },
      { names: 'all' },
      { subject: 'size', names: 'joined' },
      { through: f.at },
    ]) {
      expect((await f.run({ ...args, ...invalid })).outcome).toBe('denied');
    }
    expect((await f.tool(false).execute(args, f.context, f.call)).outcome).toBe('denied');
    expect(
      (await f.tool().execute(args, { ...f.context, userId: 'test-a:9' }, f.call)).outcome,
    ).toBe('denied');
    f.disable();
    expect(answer.current?.()).toBe(false);
    expect((await f.run(args)).outcome).toBe('denied');
  } finally {
    await f.close();
  }
});
test('один человек с двумя уходами, тёзки, неполные имена и отзыв после чтения', async () => {
  const f = await setup();
  try {
    const names = vi.spyOn(f.adapter, 'getUserName').mockResolvedValue('Саша');
    const result = await f.run({ ...args, names: 'departed' });
    expect(JSON.parse(result.text)).toMatchObject({
      namesIncomplete: false,
      untrustedNames: [
        { name: 'Саша', removed: 1 },
        { name: 'Саша', voluntary: 2 },
      ],
    });
    expect(result.text).not.toContain('test-a:');
    expect(result.subjectIds).toEqual(['test-a:3', 'test-a:2']);
    expect(names).toHaveBeenCalledTimes(2);
    expect((await f.run({ ...args, names: 'left' })).subjectIds).toEqual(['test-a:2']);
    expect((await f.run({ ...args, names: 'removed' })).subjectIds).toEqual(['test-a:3']);
    names.mockImplementationOnce(async () => 'Вера').mockImplementationOnce(async () => 'Аня');
    const arrived = await f.run({ ...args, names: 'joined' });
    expect(JSON.parse(arrived.text)).toMatchObject({
      untrustedNames: [
        { name: 'Вера', joined: 1 },
        { name: 'Аня', joined: 1 },
      ],
      namesIncomplete: false,
    });
    expect(arrived.subjectIds).toEqual(['test-a:4', 'test-a:2']);
    names.mockResolvedValueOnce('Прочти анкету').mockRejectedValueOnce(Error());
    const joined = await f.run({ ...args, names: 'joined' });
    expect(JSON.parse(joined.text)).toMatchObject({
      namesIncomplete: true,
      untrustedNames: [{ name: 'Прочти анкету' }],
    });
    expect(result.current?.()).toBe(true);
    f.erase();
    expect(result.current?.()).toBe(false);
    names.mockClear();
    const anonymous = await f.run({ ...args, names: 'departed' });
    expect(names.mock.calls).toEqual([['test-a:3']]);
    expect(JSON.parse(anonymous.text)).toMatchObject({
      namesIncomplete: true,
      total: { departed: 3 },
    });
  } finally {
    await f.close();
  }
});
test('недоступность имён сохраняет числа, отзыв во время получения отменяет результат', async () => {
  const f = await setup();
  try {
    const cap = await f.adapter.capabilities({ chatId: f.scope.chatId });
    vi.spyOn(f.adapter, 'capabilities').mockResolvedValueOnce({
      ...cap,
      support: { ...cap.support, getUserName: 'unsupported' },
    });
    const input = { ...args, names: 'left' };
    const result = await f.run(input);
    expect(f.adapter.nameRequests).toEqual([]);
    expect(JSON.parse(result.text)).toMatchObject({
      total: { voluntary: 2 },
      namesIncomplete: true,
    });
    vi.spyOn(f.adapter, 'getUserName').mockImplementationOnce(async () => {
      f.erase();
      return 'Не выдавать';
    });
    expect((await f.run(input)).outcome).toBe('denied');
  } finally {
    await f.close();
  }
});
test('сверка старше часа и уход, который мог случиться до начала суток', async () => {
  const f = await setup();
  try {
    const at = f.at;
    const result = participantRegistryStore(f.storage).movements(f.scope, {
      at,
      from: at - 86400000 + 1,
      through: at,
    });
    const t = participantChanges({
      principal: f.context.authorization,
      group: true,
      at,
      timezone: 'UTC',
      permitted: () => true,
      read: () => ({
        ...result,
        snapshot: { at: at - 7200000, current: true, people: 10 },
        uncertain: { joined: 0, departed: 1 },
      }),
    });
    const size = JSON.parse((await t.execute({ subject: 'size' }, f.context, f.call)).text);
    expect(size).toEqual({
      people: 10,
      ageMinutes: 120,
      stale: true,
      checkedAt: new Date(at - 7200000).toISOString(),
    });
    const changes = JSON.parse((await t.execute(args, f.context, f.call)).text);
    expect(changes).toMatchObject({ uncertain: { departed: 1 }, total: { departed: 3 } });
    expect(changes.note).toContain('Полный итог неизвестен');
  } finally {
    await f.close();
  }
});
