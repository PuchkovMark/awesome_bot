// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, expectTypeOf, test, vi } from 'vitest';
import { useChatCommand } from '../src/chats/settings/useChatCommand';
import { createCabinetClient } from '../src/shared/api';
import type {
  CabinetChat,
  CabinetChange,
  CommandProgress,
  CommandWrite,
  CabinetDiagnostics,
} from '../../src/contracts/cabinet-bot';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  sessionStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
const chat: CabinetChat = {
  chatId: 'vk:2000000011',
  generation: 1,
  revision: 0,
  title: 'Пример',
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
const slot = 'cabinet-command/mode/' + chat.chatId + '/1';
const saved: CabinetChange = {
  operation: 'set_chat_mode',
  mode: 'silent',
  chatId: chat.chatId,
  generation: 1,
  requestId: 'original',
};
async function mount(first: 'done' | 'working' | 'timeout' | 'restored') {
  const reads: { id: string; signal: AbortSignal; finish: (state: string) => void }[] = [];
  const changes: CabinetChange[] = [];
  const refresh = vi.fn();
  if (first === 'restored') sessionStorage.setItem(slot, JSON.stringify(saved));
  const client = createCabinetClient(
    new URL('http://localhost/'),
    vi.fn(),
    vi.fn(),
    async (_url, init) => {
      const query = JSON.parse(String(init?.body));
      if (query.operation === 'command_status') {
        const wait = Promise.withResolvers<Response>();
        reads.push({
          id: query.requestId,
          signal: init!.signal!,
          finish: (state) => wait.resolve(Response.json({ state })),
        });
        return wait.promise;
      }
      changes.push(query);
      if (first === 'timeout') throw new Error('связь потеряна');
      return Response.json({ state: first });
    },
  );
  const write = () => client.detail(saved);
  const status = () =>
    client.detail({
      operation: 'command_status',
      requestId: 'original',
      generation: 1,
      chatId: chat.chatId,
    });
  expectTypeOf(write).returns.toEqualTypeOf<Promise<CommandWrite>>();
  expectTypeOf(status).returns.toEqualTypeOf<Promise<CommandProgress>>();
  expectTypeOf(status).returns.not.toEqualTypeOf<Promise<CabinetDiagnostics>>();
  function Host() {
    const action = useChatCommand(client, chat, refresh, 'mode');
    return (
      <button onClick={() => action.send({ operation: 'set_chat_mode', mode: 'silent' })}>
        {action.message}
      </button>
    );
  }
  const el = document.createElement('main'),
    root = createRoot(el);
  await act(async () => root.render(<Host />));
  const click = () => act(async () => el.querySelector('button')!.click());
  if (first !== 'restored') await click();
  return { el, click, reads, changes, refresh, close: () => act(async () => root.unmount()) };
}

test.each(['working', 'timeout', 'restored'] as const)(
  'ожидание после %s до одного done, без второй записи',
  async (first) => {
    const f = await mount(first);
    try {
      const id = f.changes[0]?.requestId ?? 'original';
      expect(JSON.parse(sessionStorage.getItem(slot)!).requestId).toBe(id);
      expect(f.refresh).not.toHaveBeenCalled();
      expect(f.el.textContent).not.toContain('сохранено');
      await f.click();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(45000);
      });
      expect(f.reads).toHaveLength(1);
      await act(async () => f.reads[0]!.finish('working'));
      expect(f.el.textContent).toContain('выполняется');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4500);
      });
      expect(f.reads.map((r) => r.id)).toEqual([id, id]);
      await act(async () => f.reads[1]!.finish('done'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9100);
      });
      expect(f.reads).toHaveLength(2);
      expect(f.refresh).toHaveBeenCalledOnce();
      expect(f.el.textContent).toContain('сохранено');
      expect(sessionStorage.getItem(slot)).toBeNull();
      expect(f.changes).toHaveLength(first === 'restored' ? 0 : 1);
    } finally {
      await f.close();
    }
  },
);

test('немедленный успех без опроса', async () => {
  const f = await mount('done');
  try {
    expect(f.refresh).toHaveBeenCalledOnce();
    expect(f.reads).toHaveLength(0);
    expect(sessionStorage.getItem(slot)).toBeNull();
    expect(f.el.textContent).toContain('сохранено');
  } finally {
    await f.close();
  }
});

test('отсутствующий результат не запускает запись, уход прерывает запрос и игнорирует поздний успех', async () => {
  const f = await mount('restored');
  await act(async () => f.reads[0]!.finish('absent'));
  expect(f.el.textContent).toContain('требует проверки');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4500);
  });
  await f.close();
  expect(f.reads[1]!.signal.aborted).toBe(true);
  await act(async () => f.reads[1]!.finish('done'));
  expect(f.refresh).not.toHaveBeenCalled();
  expect(f.changes).toHaveLength(0);
  expect(JSON.parse(sessionStorage.getItem(slot)!)).toEqual(saved);
});

test('повтор предела 77 требует актуального разрешения и отправляет старый ключ один раз', async () => {
  const value = { ...saved, operation: 'set_budget', field: 'total', value: 77 };
  const original = {
    operation: value.operation,
    field: value.field,
    value: 77,
    chatId: chat.chatId,
    generation: 1,
    requestId: 'original',
  };
  const key = slot.replace('/mode/', '/budget/');
  sessionStorage.setItem(key, JSON.stringify(original));
  const replies = [
    Response.json({ state: 'interrupted' }),
    Response.json({ error: 'unavailable' }, { status: 503 }),
    Response.json({ state: 'interrupted' }),
  ];
  const writes: unknown[] = [];
  const refresh = vi.fn();
  const client = createCabinetClient(
    new URL('https://example.org'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const query = JSON.parse(String(init?.body));
      if (query.operation === 'command_status') return replies.shift()!;
      writes.push(query);
      return Response.json({ state: 'done' });
    },
  );
  function Budget() {
    const cmd = useChatCommand(client, chat, refresh, 'budget');
    return (
      <button
        disabled={!cmd.retry}
        onClick={() => cmd.send({ operation: 'set_budget', field: 'initiative', value: 0 })}
      >
        {cmd.message}
      </button>
    );
  }
  const el = document.createElement('main'),
    root = createRoot(el);
  try {
    await act(async () => root.render(<Budget />));
    const button = el.querySelector('button')!;
    expect(button.textContent).toContain('не применено');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4500);
    });
    expect(button.disabled).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4500);
    });
    expect(button.disabled).toBe(false);
    expect(writes).toHaveLength(0);
    await act(async () => {
      button.click();
      button.click();
    });
    expect(writes).toEqual([original]);
    expect(refresh).toHaveBeenCalledOnce();
    expect(sessionStorage.getItem(key)).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});
