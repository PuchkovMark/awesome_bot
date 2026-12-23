import { expect, test, vi } from 'vitest';
import { conversationActivity } from '../src/channels/vk/conversation-activity';
import type { ConnectionScope } from '../src/contracts/index';
import { answer, fixture, mention, peer } from './helpers/application-response-fixture';

const scope = { chatId: 'vk:2000000001', generation: 1 } as unknown as ConnectionScope;
function activity() {
  const sendTyping = vi.fn(async () => {});
  const markRead = vi.fn(async () => {});
  const stop = new AbortController();
  const status = { offline: false, valid: true };
  const guard = {
    signal: stop.signal,
    isCurrent: () => status.valid,
    allow: async () => status.valid,
  };
  const service = conversationActivity(
    { sendTyping, markRead },
    () => guard,
    () => status.offline,
  );
  const work = () => service.showTyping(scope, guard);
  return { sendTyping, markRead, service, work, status, stop };
}
test('набор начинается сразу, при обрыве ждёт, возобновляется и гаснет при отзыве', async () => {
  vi.useFakeTimers();
  const a = activity();
  try {
    const done = a.work();
    expect(a.sendTyping).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4999);
    expect(a.sendTyping).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(a.sendTyping).toHaveBeenCalledTimes(2);
    a.status.offline = true;
    await vi.advanceTimersByTimeAsync(15000);
    expect(a.sendTyping).toHaveBeenCalledTimes(2);
    a.status.offline = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(a.sendTyping).toHaveBeenCalledTimes(3);
    a.status.valid = false;
    await vi.advanceTimersByTimeAsync(15000);
    await done;
    expect(a.sendTyping).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    a.stop.abort();
    vi.useRealTimers();
  }
});
test('при двух отказах VK прекращаем попытки в этой работе', async () => {
  vi.useFakeTimers();
  const a = activity();
  a.sendTyping.mockRejectedValue(Error('VK 10'));
  try {
    const done = a.work();
    await vi.advanceTimersByTimeAsync(120000);
    await done;
    expect(a.service.stats().typingFailed).toBe(2);
    expect(a.sendTyping).toHaveBeenCalledTimes(2);
  } finally {
    a.stop.abort();
    vi.useRealTimers();
  }
});
test('задержка VK не запускает пересекающихся запросов, отмена освобождает ожидание', async () => {
  vi.useFakeTimers();
  const a = activity();
  const held = Promise.withResolvers<void>();
  a.sendTyping.mockReturnValue(held.promise);
  try {
    const done = a.work();
    await vi.advanceTimersByTimeAsync(55000);
    expect(a.sendTyping).toHaveBeenCalledOnce();
    a.stop.abort();
    await done;
    held.resolve();
    await vi.advanceTimersByTimeAsync(5000);
    expect(a.sendTyping).toHaveBeenCalledOnce();
  } finally {
    a.stop.abort();
    held.resolve();
    vi.useRealTimers();
  }
});

test.each(['обращение по имени', 'прямое упоминание', 'личка'] as const)(
  '%s — только принятая просьба, без добавочных сообщений',
  async (variant) => {
    const events: string[] = [];
    const reads: Record<string, number | string>[] = [];
    const dest = variant === 'личка' ? 41 : peer;
    const app = await fixture({
      beforeVkRequest: async (method, args) => {
        if (method === 'messages.markAsRead') reads.push(args);
        if (method === 'messages.setActivity' || method === 'messages.markAsRead')
          events.push(method);
      },
    });
    const pending = Promise.withResolvers<typeof answer>();
    app.complete.mockImplementationOnce(() => pending.promise);
    try {
      app.assess.mockResolvedValueOnce({
        kind: 'complete',
        text: 'ответить',
        usage: { input: 5, output: 1 },
      });
      const id = app.submit(
        variant === 'обращение по имени'
          ? 'Пенёк, сделай памятку'
          : variant === 'личка'
            ? 'Сделай памятку'
            : mention,
        41,
        undefined,
        dest,
      );
      await vi.waitFor(() => expect(app.complete).toHaveBeenCalledOnce(), { timeout: 7000 });
      await vi.waitFor(() => expect(events).toHaveLength(2), { timeout: 3000 });
      expect(reads).toEqual([{ peer_id: dest, up_to_cmid: id }]);
      expect(events).toContain('messages.setActivity');
      expect(app.sends).toHaveLength(0);
      pending.resolve(answer);
      expect((await app.trace(id, 7000, dest)).payload.publication.status).toBe('delivered');
      expect(app.sends).toHaveLength(1);
      expect(reads).toHaveLength(1);
    } finally {
      pending.resolve(answer);
      await app.close();
    }
  },
);
test('решение промолчать не даёт статусов, недоступность индикации не мешает ответу', async () => {
  const events: string[] = [];
  const app = await fixture({
    beforeVkRequest: async (method) => {
      if (method === 'messages.markAsRead' || method === 'messages.setActivity') {
        events.push(method);
        throw Error('no activity');
      }
    },
  });
  try {
    app.assess.mockResolvedValueOnce({
      kind: 'complete',
      text: 'промолчать',
      usage: { input: 10, output: 3 },
    });
    const ignored = app.submit('Пенёк вчера нам помог');
    await app.journaled(ignored);
    await vi.waitFor(() => expect(app.assess).toHaveBeenCalledOnce(), { timeout: 6000 });
    expect(events).toEqual([]);
    const id = app.submit(mention);
    expect((await app.trace(id, 7000)).payload.publication.status).toBe('delivered');
    expect(events).toContain('messages.setActivity');
    expect(events).toContain('messages.markAsRead');
    expect(app.sends).toHaveLength(1);
  } finally {
    await app.close();
  }
});

test('зависший вызов набора ограничен одной попыткой, следующая обновляет индикатор', async () => {
  vi.useFakeTimers();
  const a = activity();
  const limit = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(limit.signal);
  const held = Promise.withResolvers<void>();
  a.sendTyping.mockReturnValueOnce(held.promise);
  try {
    const done = a.work();
    expect(timeout).toHaveBeenCalledWith(4000);
    limit.abort();
    await vi.advanceTimersByTimeAsync(4999);
    expect(a.sendTyping).toHaveBeenCalledOnce();
    expect(a.service.stats().typingFailed).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(a.sendTyping).toHaveBeenCalledTimes(2);
    a.stop.abort();
    await done;
  } finally {
    a.stop.abort();
    held.resolve();
    timeout.mockRestore();
    vi.useRealTimers();
  }
});
