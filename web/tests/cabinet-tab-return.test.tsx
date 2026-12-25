// @vitest-environment jsdom
import { act } from 'react';
import { useChatList } from '../src/chats/useChatList';
import { createRoot } from 'react-dom/client';
import { vi, expect, test } from 'vitest';
import { useCabinetWatch } from '../src/shared/live/useCabinetWatch';
import { LiveStatus } from '../src/shared/live/LiveStatus';
import type { CabinetClient } from '../src/shared/api';
import type { CabinetWatch } from '../../src/contracts/cabinet-live';

test.each(['members', 'passport'] as const)(
  'возврат на вкладку %s проверяет область один раз без сигнала обрыва',
  async (section) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const detail = vi.fn(async (q: CabinetWatch, signal: AbortSignal) => {
      if (q.cursor)
        await new Promise((resolve) => {
          signal.addEventListener('abort', resolve);
        });
      return {
        topic: q.topic,
        guard: 'g'.repeat(43),
        cursor: 'x'.repeat(43),
        changes: { settings: 's'.repeat(43) },
      };
    });
    const client = { detail } as unknown as CabinetClient;
    function Screen() {
      const watch = useCabinetWatch(
        client,
        'local',
        { chatId: 'vk:2000000001', generation: 1 },
        vi.fn(),
        section,
      );
      return (
        <>
          <input defaultValue="Орлова" />
          <LiveStatus status={watch.status} />
        </>
      );
    }
    const event = (name: string) =>
      (name === 'visibilitychange' ? document : window).dispatchEvent(new Event(name));
    try {
      await act(async () => root.render(<Screen />));
      const input = host.querySelector('input')!;
      input.focus();
      await act(() => vi.advanceTimersByTimeAsync(200));
      const calls = section === 'members' ? 2 : 1;
      expect(detail).toHaveBeenCalledTimes(calls);
      await act(async () => {
        event('focus');
        event('pageshow');
      });
      expect(detail).toHaveBeenCalledTimes(calls);
      hidden.mockReturnValue(true);
      await act(async () => {
        event('visibilitychange');
        event('pagehide');
      });
      if (section === 'members') expect(detail.mock.calls[1]![1].aborted).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(31000));
      expect(host.textContent).not.toContain('Восстанавливаем');
      hidden.mockReturnValue(false);
      await act(async () => {
        event('focus');
        event('visibilitychange');
        event('pageshow');
        event('online');
      });
      expect(detail).toHaveBeenCalledTimes(calls + 1);
      expect(detail.mock.calls.at(-1)![0]).not.toHaveProperty('cursor');
      expect(document.activeElement).toBe(input);
      expect(host.textContent).not.toContain('Восстанавливаем');
      online.mockReturnValue(false);
      await act(async () => {
        event('offline');
      });
      expect(host.textContent).toContain('Восстанавливаем');
      online.mockReturnValue(true);
      await act(async () => {
        event('online');
        event('focus');
      });
      expect(detail).toHaveBeenCalledTimes(calls + 2);
    } finally {
      act(() => root.unmount());
      host.remove();
      vi.restoreAllMocks();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);

test('сверка раздела сохраняет название беседы до ручного обновления', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  let title = 'Клуб',
    todayMessages = 1;
  const read = vi.fn(async () => ({
    chats: [
      {
        chatId: 'vk:2000000001' as const,
        generation: 1,
        title,
        todayMessages,
        role: 'admin' as const,
      },
    ],
    next: null,
  }));
  function Screen({ stamp, reload }: { stamp: string | undefined; reload: number }) {
    const row = useChatList('list', stamp, reload, read)?.data?.chats[0];
    return (
      <p>
        {row?.title} {row?.todayMessages}
      </p>
    );
  }
  const show = (stamp: string | undefined, reload = 0) =>
    act(async () => root.render(<Screen stamp={stamp} reload={reload} />));
  try {
    await show('a');
    title = 'Новое название';
    todayMessages++;
    await show(undefined);
    await show('a');
    expect(read).toHaveBeenCalledTimes(1);
    await show('b');
    expect(host.textContent).toBe('Клуб 2');
    await show('b', 1);
    expect(host.textContent).toBe('Новое название 2');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
