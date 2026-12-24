// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import type { CabinetChat, CabinetQuery } from '../../src/contracts/cabinet-bot';
import { ChatDetails } from '../src/chats/ChatDetails';
import { ChatReports } from '../src/reports/ChatReports';
import { LiveChanges } from '../src/shared/live/LiveChanges';
import { createCabinetClient } from '../src/shared/api';
import { ChatList } from '../src/chats/ChatList';
import { LocalChats } from '../src/chats/LocalChats';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
});
afterEach(() => vi.unstubAllGlobals());
const chat: CabinetChat = {
  chatId: 'vk:2000000001',
  generation: 1,
  revision: 0,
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
const error = () => Response.json({ error: 'unavailable' }, { status: 503 });

test.each([65, 80])(
  'после двух сбоев подтверждён остаток %i, диагностика обновляется независимо',
  async (remaining) => {
    let n = 0;
    const queries: string[] = [];
    const client = createCabinetClient(
      new URL(remaining === 80 ? 'http://localhost/mini' : 'http://localhost/'),
      vi.fn(),
      vi.fn(),
      async (_, init) => {
        const q: CabinetQuery = JSON.parse(String(init?.body));
        queries.push(q.operation);
        if (q.operation === 'settings') return Response.json({ enabled: true, mode: 'normal' });
        if (n === 1 || n === 2) return error();
        if (q.operation === 'diagnostics') return Response.json({ delivered: null, latest: null });
        if (q.operation !== 'budget') throw Error('лишняя запись');
        return Response.json({
          period: { from: 0, through: 100 },
          total: {
            limit: 100,
            remaining: n ? remaining : 80,
            confirmed: 20,
            reserved: 0,
            incompleteAttempts: 0,
          },
          initiative: null,
          images: { limit: 10, remaining: 10, authorLimit: 5, decline: null },
        });
      },
    );
    const el = document.createElement('div'),
      root = createRoot(el);
    const render = () =>
      act(async () =>
        root.render(
          <LiveChanges.Provider value={{ budget: String(n), diagnostics: String(n) }}>
            <ChatDetails
              chat={chat}
              client={client}
              back={vi.fn()}
              tab="budget"
              setTab={vi.fn()}
              refresh={vi.fn()}
              liveStatus="live"
            />
            <ChatDetails
              chat={chat}
              client={client}
              back={vi.fn()}
              tab="diagnostics"
              setTab={vi.fn()}
              refresh={vi.fn()}
            />
          </LiveChanges.Provider>,
        ),
      );
    try {
      await render();
      expect(el.textContent).toContain('Остаток 80');
      for (n = 1; n <= 2; n++) {
        await render();
        expect(el.textContent?.match(/Не удалось обновить остаток/g)).toHaveLength(1);
        expect(el.textContent).toContain('Не удалось обновить диагностику');
        expect(el.textContent).toContain('Остаток 80');
      }
      await render();
      expect(el.textContent).toContain('Остаток ' + remaining);
      expect(el.textContent).not.toContain('последней успешной');
      expect(queries.every((q) => ['budget', 'diagnostics', 'settings'].includes(q))).toBe(true);
    } finally {
      await act(async () => root.unmount());
    }
  },
);

test.each(['owner', 'local'] as const)(
  'при сбое списка сохраняется проверенная страница, %s',
  async (view) => {
    let failed = false;
    const client = createCabinetClient(
      new URL('http://localhost/'),
      vi.fn(),
      vi.fn(),
      async (_, init) => {
        const q = JSON.parse(String(init?.body));
        if (q.operation === 'watch') return Response.json({ cursor: '1', changes: { list: '1' } });
        if (failed) return error();
        return Response.json({
          chats: [{ ...chat, role: 'admin', todayMessages: 0 }],
          next: null,
          day: 0,
          through: 1,
        });
      },
    );
    const el = document.createElement('div'),
      root = createRoot(el);
    const refresh = () =>
      act(async () =>
        [...el.querySelectorAll('button')]
          .find((b) => b.textContent === 'Обновить список')!
          .click(),
      );
    try {
      await act(async () =>
        root.render(
          view === 'local' ? (
            <LocalChats client={client} />
          ) : (
            <ChatList client={client} access={vi.fn()} />
          ),
        ),
      );
      failed = true;
      await refresh();
      expect(el.textContent).toContain('Группа');
      expect(el.textContent).toContain('Не удалось обновить список');
      failed = false;
      await refresh();
      expect(el.textContent).not.toContain('Не удалось обновить');
    } finally {
      await act(async () => root.unmount());
    }
  },
);

test.each(['activity', 'tokens'] as const)(
  'временный сбой отчёта %s и отзыв доступа',
  async (kind) => {
    let n = 0;
    const amount = {
      attempts: '0',
      input: '0',
      output: '0',
      unknownInput: '0',
      unknownOutput: '0',
    };
    const onDenied = vi.fn();
    const client = createCabinetClient(new URL('http://localhost/'), vi.fn(), vi.fn(), async () => {
      if (n === 1) return error();
      if (n === 3) return Response.json({ error: 'forbidden' }, { status: 403 });
      return Response.json({
        section: kind,
        report: {
          period: 'today',
          granularity: 'hour',
          from: 0,
          through: 10,
          points: [],
          total: null,
          startedAt: null,
          requestsStartedAt: null,
          operationsStartedAt: null,
          operations: [],
          split: { startedAt: null, image: amount, web: amount, both: amount, generator: amount },
        },
      });
    });
    const el = document.createElement('div'),
      root = createRoot(el);
    const render = () =>
      act(async () =>
        root.render(
          <LiveChanges.Provider value={{ reports: String(n) }}>
            <ChatReports
              view="local"
              chat={chat}
              client={client}
              kind={kind}
              period="today"
              setPeriod={vi.fn()}
              onDenied={onDenied}
            />
          </LiveChanges.Provider>,
        ),
      );
    try {
      await render();
      n++;
      await render();
      expect(el.textContent).toContain('Не удалось обновить отчёт');
      n++;
      await render();
      expect(el.textContent).not.toContain('Не удалось обновить');
      n++;
      await render();
      expect(onDenied).toHaveBeenCalledOnce();
      expect(el.textContent).toContain('Доступ к этим данным закрыт');
      expect(el.textContent).not.toContain('последней успешной');
    } finally {
      await act(async () => root.unmount());
    }
  },
);
