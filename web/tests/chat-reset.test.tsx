// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { useResetReceipt } from '../src/chats/settings/useResetReceipt';
import { ResetReceipt } from '../src/chats/settings/ChatReconnection';
import { createCabinetClient } from '../src/shared/api';
import type { CabinetChat } from '../../src/contracts/cabinet-bot';

const chat: CabinetChat = {
  chatId: 'vk:2000000001',
  generation: 2,
  revision: 1,
  title: 'Группа',
  kind: 'group',
  platform: 'vk',
  mode: 'normal',
  state: 'active',
  reason: null,
  enabled: true,
  images: 0,
  web: 0,
  startedAt: null,
};
const slot = 'cabinet-reset-receipt/' + chat.chatId;
const saved = {
  chatId: chat.chatId,
  generation: 1,
  revision: 3,
  requestId: 'reset-1',
  ticket: crypto.randomUUID(),
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.setItem(slot, JSON.stringify(saved));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
function fixture() {
  const requests: { query: unknown; signal: AbortSignal; respond: (res: Response) => void }[] = [];
  const client = createCabinetClient(
    new URL('http://localhost/'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const wait = Promise.withResolvers<Response>();
      requests.push({
        query: JSON.parse(String(init?.body)),
        signal: init!.signal!,
        respond: wait.resolve,
      });
      return wait.promise;
    },
  );
  const el = document.createElement('div'),
    root = createRoot(el);
  function Host() {
    return <ResetReceipt receipt={useResetReceipt(client, chat)} />;
  }
  const show = (key: number) => act(async () => root.render(<Host key={key} />));
  const reply = (i: number, state: string, status = 200) =>
    act(async () =>
      requests[i]!.respond(
        Response.json(
          status === 200 ? { state, ticket: saved.ticket, expiresAt: 0 } : { error: state },
          { status },
        ),
      ),
    );
  return { el, show, reply, requests, close: () => act(async () => root.unmount()) };
}
test.each(['confirmed', 'cancelled'] as const)(
  'одно чтение до %s, поздний отказ отменённого чтения не меняет результат',
  async (state) => {
    const f = fixture();
    try {
      await f.show(1);
      await tick(15500);
      expect(f.requests).toHaveLength(1);
      await f.reply(0, 'prepared');
      await tick(4999);
      expect(f.requests).toHaveLength(1);
      await tick(1);
      await f.reply(1, 'shown');
      await tick(5000);
      await f.reply(2, 'unavailable', 503);
      await tick(5000);
      expect(f.requests).toHaveLength(4);
      await f.show(2);
      expect(f.requests[3]!.signal.aborted).toBe(true);
      await f.reply(4, state);
      await f.reply(3, 'unavailable', 503);
      await tick(20000);
      expect(f.requests).toHaveLength(5);
      expect(
        f.requests.every((r) => JSON.stringify(r.query) === JSON.stringify(f.requests[0]!.query)),
      ).toBe(true);
      expect(f.requests[0]!.query).toEqual({ ...saved, operation: 'reset_status' });
      expect(f.el.textContent).toContain(state === 'confirmed' ? 'подтверждено' : 'отменён');
      expect(sessionStorage.getItem(slot)).toBeNull();
    } finally {
      await f.close();
    }
  },
);
test.each([403, 409, 401])('отказ %i останавливает проверку', async (status) => {
  const f = fixture();
  try {
    await f.show(1);
    await f.reply(0, 'forbidden', status);
    await tick(20000);
    expect(f.requests).toHaveLength(1);
    expect(f.el.textContent).not.toMatch(/подтверждено|отменён/);
  } finally {
    await f.close();
  }
});
test('уход отменяет запрос и сохраняет билет', async () => {
  const f = fixture();
  await f.show(1);
  await f.close();
  expect(f.requests[0]?.signal.aborted).toBe(true);
  await f.reply(0, 'confirmed');
  expect(sessionStorage.getItem(slot)).toBe(JSON.stringify(saved));
});
