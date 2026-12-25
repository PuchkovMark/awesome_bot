import { tokenBudgetStore, tokenBudgetWindowMs } from '../src/storage/token-budget-store';
import { test, expect } from 'vitest';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
import { validPanel } from '../src/contracts/cabinet-refresh';
import { cabinetSnapshot } from '../src/storage/cabinet-participants';
import { openStorage, scopeFor } from './helpers/connection-scope';
test('показатели ограничены текущей страницей без сведений о проголосовавших', () => {
  const query = {
    operation: 'panel_metrics',
    chatId: 'vk:2000000001',
    generation: 1,
    view: 'local',
    polls: [{ id: 1, signature: 'a'.repeat(64) }],
  } as const;
  const request = { ...query, polls: [...query.polls] };
  expect(cabinetQuery(request)).toEqual(request);
  expect(
    cabinetQuery({
      ...request,
      polls: Array.from({ length: 26 }, (_, i) => ({ id: i + 1, signature: 'a'.repeat(64) })),
    }),
  ).toBeUndefined();
  const vote = { id: 1, counts: [3, 4], closed: true };
  expect(validPanel(request, { history: null, votes: [vote] })).toBe(true);
  expect(validPanel(request, { history: null, votes: [{ ...vote, user: 'vk:1' }] })).toBe(false);
  expect(validPanel(request, { history: null, votes: [{ ...vote, id: 2 }] })).toBe(false);
});
test('сутки UTC и сообщения меняют только относящиеся к ним показатели', async () => {
  const storage = await openStorage(':memory:');
  try {
    const scope = scopeFor(storage, 'vk:2000000001');
    const at = Date.UTC(2026, 11, 23, 23, 59, 59);
    await storage.chats.create(scope, {
      enabled: true,
      responseMode: 'normal',
      createdAt: at - 5000,
    });
    const snapshot = (
      topic: 'conversation' | 'memory' | 'budget' | 'members' | 'polls' | 'overview_reports',
      now = at,
    ) =>
      cabinetSnapshot(
        storage,
        'vk:17',
        {
          operation: 'watch',
          chatId: scope.chatId,
          generation: scope.generation,
          topic,
          view: 'owner',
        },
        () => true,
        now,
      )!.changes;
    const before = snapshot('conversation'),
      memory = snapshot('memory'),
      budget = snapshot('budget'),
      polls = snapshot('polls');
    expect(snapshot('members', at + 1000)).not.toEqual(snapshot('members'));
    expect(snapshot('overview_reports', at + 1000).reports).not.toBe(
      snapshot('overview_reports').reports,
    );
    await storage.messages.append(scope, {
      chatId: scope.chatId,
      messageId: '1',
      userId: 'vk:17',
      role: 'user',
      authorName: 'Участник',
      senderBot: false,
      timestamp: at,
      text: 'Пример',
    });
    expect(snapshot('conversation').messages).not.toBe(before.messages);
    expect(snapshot('conversation').movements).toBe(before.movements);
    expect(snapshot('memory')).not.toEqual(memory);
    expect(snapshot('budget')).toEqual(budget);
    expect(snapshot('polls')).toEqual(polls);
    const start = at - 10_000;
    const store = tokenBudgetStore(storage);
    expect(
      store.reserve(
        scope,
        true,
        { key: 'job:1:1', purpose: 'direct', input: 20, output: 40 },
        start,
      ),
    ).toBe(true);
    const expires = start + tokenBudgetWindowMs;
    expect(snapshot('budget', expires)).not.toEqual(snapshot('budget', expires - 1));
    expect(snapshot('budget', expires + 1)).toEqual(snapshot('budget', expires));
  } finally {
    await storage.close();
  }
});
