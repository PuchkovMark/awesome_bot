import { test, expect, vi } from 'vitest';
import { call, calls, task, result, helperFixture } from './helpers/delegation-fixture';
import { branchReaders } from '../src/app/mastra/delegation';
import { authorizationFixture } from './helpers/authorization-fixture';
import { scopeForService } from './helpers/connection-scope';
import { FakeAdapter } from './helpers/fake-adapters';

test('два изолированных сеанса по четыре чтения, один повтор и недоступная третья ветвь', async () => {
  const sessions = new Map<string, Set<string>>();
  const { execute, attempt, tool } = helperFixture();
  tool.mockImplementation(async ({ id }) => ({
    ref: 'read:' + id,
    text: 'Сведение ' + id,
    messageIds: [12],
  }));
  attempt.mockImplementation(async (request) => {
    const goal = JSON.parse(request.messages[0]!.text!).goal as string;
    const seen = sessions.get(goal) ?? new Set<string>();
    sessions.set(goal, seen.add(request.sessionId));
    const page = request.messages.filter((m) => m.role === 'tool').length;
    return page < 4
      ? calls(call('history_search', goal + page, { query: 'Чтение ' + page }))
      : result('Готово', ['read:' + goal + 3]);
  });
  const first = task('one', ['history_search']);
  const jobs = await Promise.all([execute(first), execute(task('two', ['history_search']))]);
  expect(jobs.map((r) => r.status)).toEqual(['complete', 'complete']);
  expect(sessions.size).toBe(2);
  const ids = [...sessions.values()].flatMap((s) => [...s]);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
  expect(ids).not.toContain('test');
  expect((await execute(first)).status).toBe('complete');
  expect((await execute(task('third'))).status).toBe('limit');
  expect(tool).toHaveBeenCalledTimes(8);
});
test('помощник не делегирует дальше, не публикует и не возвращает отозванный результат', async () => {
  const auth = await authorizationFixture();
  try {
    const chatId = 'test-a:one',
      userId = 'test-a:actor',
      platform = 'test-a';
    const scope = scopeForService(auth.service, chatId);
    let enabled = true;
    const run = vi.fn(async () => {
      enabled = false;
      return { text: 'Скрыто' };
    });
    const readers = branchReaders(
      ['history_search', 'delegate', 'respond_to', 'respond_topic', 'run_code'].map((name) => ({
        name,
        description: name,
        access: 'read' as const,
        parameters: { type: 'object' as const, properties: {} },
        execute: run,
      })),
      {
        platform,
        chatId,
        userId,
        isAdmin: false,
        adapter: new FakeAdapter(platform),
        authorization: auth.service.context({ scope, userId }),
      },
      () => true,
      () => enabled,
    );
    expect(readers.allowedTools().map((t) => t.name)).toEqual(['history_search']);
    for (const name of ['delegate', 'respond_to', 'respond_topic', 'run_code'])
      expect((await readers.execute(call(name, 'read', {}), () => true, undefined)).outcome).toBe(
        'denied',
      );
    expect(run).not.toHaveBeenCalled();
    const hidden = await readers.execute(call('history_search', 'ok', {}), () => true, undefined);
    expect(hidden.outcome).toBe('denied');
    expect(hidden.text).not.toContain('Скрыто');
    expect(run).toHaveBeenCalledOnce();
  } finally {
    await auth.close();
  }
});
