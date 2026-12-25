// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Cabinet } from '../src/app/Cabinet';
import { createCabinetClient } from '../src/shared/api';
import { localHash } from '../src/shared/local-route';
import type { CabinetChat, CabinetQuery } from '../../src/contracts/cabinet-bot';
import { overviewReply } from './overview-fixture';

const group: CabinetChat = {
  chatId: 'vk:2000000008',
  generation: 1,
  revision: 1,
  title: 'Озёрный клуб',
  kind: 'group',
  platform: 'vk',
  mode: 'normal',
  enabled: true,
  state: 'active',
  reason: null,
  images: 0,
  web: 0,
  startedAt: null,
};
const paused: CabinetChat = {
  ...group,
  state: 'uncertain',
  reason: 'observation_lost',
  revision: 2,
};
const personal: CabinetChat = {
  ...paused,
  chatId: 'vk:77',
  kind: 'private',
  title: 'Личная беседа',
  reason: null,
};
const delivered = { at: 1, delivery: 'delivered', reason: 'complete', cause: 'mention', media: [] };
const latest = { at: 2, delivery: 'failed', reason: 'quota_exhausted', cause: 'name', media: [] };
const pauseText = 'Диагностика будет доступна после подтверждения подключения.';
const failure = (status: number) => Response.json({ error: 'unavailable' }, { status });

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  history.replaceState(null, '', '/');
});

function cabinet(chat: CabinetChat = group) {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const queries: CabinetQuery[] = [];
  const state = {
    chat,
    settings: 'a',
    trace: 'b',
    intercept: (
      _query: CabinetQuery,
      _signal?: AbortSignal | null,
    ): Response | Promise<Response> | undefined => undefined,
  };
  const list = () => Response.json({ chats: [state.chat], day: 0, through: 10, next: null });
  const open = async (
    path: 'link' | 'list' | 'local' = 'link',
    role: 'owner' | 'local' = 'owner',
  ) => {
    const hash =
      path === 'link'
        ? localHash({
            view: 'owner',
            section: 'diagnostics',
            chatId: chat.chatId,
            generation: chat.generation,
          })
        : path === 'local'
          ? '#view=local&section=list'
          : '';
    history.replaceState(null, '', '/' + hash);
    const client = createCabinetClient(
      new URL(location.href),
      vi.fn(),
      vi.fn(),
      async (path, init) => {
        if (path === '/api/access') return Response.json({ role });
        if (path === '/api/logout') return new Response(null, { status: 204 });
        const query: CabinetQuery = JSON.parse(String(init?.body));
        queries.push(query);
        const response = state.intercept(query, init?.signal);
        if (response) return response;
        if (query.operation === 'watch' && query.topic === 'diagnostics')
          return Response.json({
            topic: query.topic,
            cursor: (state.settings + state.trace).padEnd(43, 'c'),
            changes: { settings: state.settings.repeat(43), diagnostics: state.trace.repeat(43) },
          });
        if (query.operation === 'chats') return list();
        if (query.operation === 'diagnostics')
          return state.chat.state === 'uncertain'
            ? failure(409)
            : Response.json({ delivered, latest });
        if (query.operation === 'settings')
          return Response.json({ enabled: state.chat.enabled, mode: state.chat.mode });
        return Response.json(overviewReply(query));
      },
    );
    await act(async () => root.render(<Cabinet client={client} />));
  };
  const click = async (label: string) =>
    act(async () => {
      const button = [...host.querySelectorAll('button')].find(
        (b) => b.textContent === label || b.ariaLabel === label,
      );
      if (!button) throw Error('Нет кнопки ' + label);
      button.click();
    });
  return {
    host,
    state,
    list,
    open,
    click,
    queries,
    count: (op: CabinetQuery['operation']) => queries.filter((q) => q.operation === op).length,
    close() {
      act(() => root.unmount());
      host.remove();
    },
  };
}

test.each([paused, personal])(
  'пауза в $kind из списка и по ссылке исключает чтение трассировок',
  async (row) => {
    for (const path of ['link', 'list'] as const) {
      const f = cabinet(row);
      try {
        await f.open(path);
        if (path === 'list') {
          await act(async () => f.host.querySelector<HTMLButtonElement>('.chat-row')!.click());
          await f.click('Диагностика');
        }
        expect(f.host.textContent).toContain('Подключение на паузе');
        if (row.reason)
          expect(f.host.textContent).toContain('Прервалось наблюдение за событиями VK');
        expect(f.host.textContent).toContain(pauseText);
        expect(f.host.textContent).not.toMatch(/Обновите список|Последнее обращение/);
        await f.click('Открыть подключение');
        expect(f.host.querySelector('h1')?.textContent).toBe('Подключение');
        await f.click('Диагностика');
        expect(f.host.textContent).toContain(pauseText);
        expect(f.count('diagnostics')).toBe(0);
        expect(f.queries.every((q) => q.operation === 'watch' || q.operation === 'chats')).toBe(
          true,
        );
      } finally {
        f.close();
      }
    }
  },
);

test('выключенный бот с подтверждённым подключением сохраняет отдельные записи диагностики', async () => {
  const f = cabinet({ ...group, enabled: false });
  try {
    await f.open();
    expect(f.host.textContent).toMatch(
      /Последний подтверждённый ответ.*Упоминание бота.*Последнее обращение.*Исчерпана квота/,
    );
    for (const [data, shown, hidden] of [
      [{ delivered: null, latest }, 'Исчерпана квота', 'Упоминание бота'],
      [{ delivered, latest: null }, 'Упоминание бота', 'Исчерпана квота'],
    ] as const) {
      f.state.intercept = (q) => (q.operation === 'diagnostics' ? Response.json(data) : undefined);
      await f.click('Обновить карточку');
      expect(f.host.textContent).toContain(shown);
      expect(f.host.textContent).not.toContain(hidden);
      expect(f.host.textContent).toContain('Нет доступной диагностики');
    }
  } finally {
    f.close();
  }
});

test.each(['owner', 'local'] as const)(
  'местный режим %s не открывает диагностику',
  async (role) => {
    const f = cabinet();
    try {
      await f.open(role === 'owner' ? 'local' : 'link', role);
      await f.click(group.title!);
      expect(f.host.querySelector('h1')?.textContent).toBe('Обзор');
      expect(f.host.textContent).not.toContain('Диагностика');
      expect(f.count('diagnostics')).toBe(0);
    } finally {
      f.close();
    }
  },
);

const advanceWatch = () => act(() => vi.advanceTimersByTimeAsync(110));

test('при переходе из подключения диагностика ждёт начатую сверку той же версии', async () => {
  const f = cabinet();
  const pending = Promise.withResolvers<Response>();
  try {
    await f.open('list');
    await act(async () => f.host.querySelector<HTMLButtonElement>('.chat-row')!.click());
    const before = f.count('chats');
    f.state.intercept = (q) => {
      if (q.operation === 'chats') return pending.promise;
      if (q.operation === 'diagnostics') return failure(409);
    };
    await f.click('Диагностика');
    expect(f.count('chats')).toBe(before + 1);
    expect(f.count('diagnostics')).toBe(0);
    f.state.chat = paused;
    await act(async () => pending.resolve(f.list()));
    expect(f.host.textContent).toContain(pauseText);
    expect(f.count('chats')).toBe(before + 1);
    expect(f.count('diagnostics')).toBe(0);
  } finally {
    f.close();
  }
});

test.each([200, 403, 409])(
  'смена настроек скрывает прежний ответ до чтения списка, поздний %s ничего не меняет',
  async (status) => {
    const f = cabinet();
    const late = Promise.withResolvers<Response>();
    const pending = Promise.withResolvers<Response>();
    let flight: AbortSignal | null | undefined;
    try {
      await f.open();
      expect(f.host.textContent).toContain('Упоминание бота');
      f.state.intercept = (q, signal) => {
        if (q.operation === 'diagnostics') {
          flight = signal;
          return late.promise;
        }
        if (q.operation === 'chats') return pending.promise;
      };
      const button = [...f.host.querySelectorAll('button')].find(
        (b) => b.textContent === 'Обновить карточку',
      )!;
      act(() => button.focus());
      f.state.trace = 'c';
      await advanceWatch();
      expect(f.count('diagnostics')).toBe(2);
      expect(f.host.textContent).toContain('Упоминание бота');
      expect(document.activeElement).toBe(button);
      f.state.settings = 'p';
      f.state.chat = paused;
      await advanceWatch();
      expect(f.host.textContent).not.toContain('Упоминание бота');
      expect(f.host.textContent).toContain('Проверяем подключение');
      expect(flight?.aborted).toBe(true);
      if (status === 409) {
        await act(async () => late.resolve(failure(status)));
        expect(f.count('chats')).toBe(2);
        expect(f.host.textContent).toContain('Проверяем подключение');
      }
      await act(async () => pending.resolve(f.list()));
      expect(f.host.textContent).toContain(pauseText);
      if (status !== 409)
        await act(async () =>
          late.resolve(status === 200 ? Response.json({ delivered, latest }) : failure(status)),
        );
      expect(f.host.textContent).toContain(pauseText);
      expect(f.count('chats')).toBe(2);
      expect(f.count('diagnostics')).toBe(2);
      f.state.chat = { ...group, revision: 3 };
      f.state.settings = 'a';
      f.state.intercept = (q) =>
        q.operation === 'diagnostics' ? Response.json({ delivered: null, latest }) : undefined;
      await advanceWatch();
      expect(f.count('diagnostics')).toBe(3);
      expect(f.host.textContent).toContain('Исчерпана квота');
      expect(f.host.textContent).not.toContain('Упоминание бота');
    } finally {
      f.close();
    }
  },
);

test.each(['pause', 'new', 'again', 'failure'] as const)(
  'после 409 выполняется одна сверка подключения, %s',
  async (result) => {
    const f = cabinet();
    try {
      await f.open();
      f.state.intercept = (q) => {
        if (q.operation === 'diagnostics') return failure(409);
        if (q.operation === 'chats' && result === 'failure') return failure(503);
      };
      if (result === 'pause') f.state.chat = paused;
      if (result === 'new') f.state.chat = { ...group, generation: 2 };
      await f.click('Обновить карточку');
      await act(() => vi.advanceTimersByTimeAsync(2500));
      expect(f.host.textContent).not.toMatch(/Обновите список|Упоминание бота/);
      expect(f.count('diagnostics')).toBe(result === 'again' ? 3 : 2);
      if (result === 'new') {
        expect(f.host.querySelector('.chat-row')).not.toBeNull();
        expect(location.hash).not.toContain('diagnostics');
        return;
      }
      expect(f.count('chats')).toBe(2);
      if (result === 'pause') {
        expect(f.host.textContent).toContain(pauseText);
        return;
      }
      f.state.intercept = () => undefined;
      await f.click('Повторить');
      expect(f.host.textContent).toContain('Упоминание бота');
      expect(f.count('chats')).toBe(3);
    } finally {
      f.close();
    }
  },
);

test.each([401, 403])(
  'отказ %s при повторном чтении закрывает раздел владельца',
  async (status) => {
    const f = cabinet();
    try {
      await f.open();
      f.state.intercept = (q) => (q.operation === 'diagnostics' ? failure(status) : undefined);
      await f.click('Обновить карточку');
      expect(f.host.textContent).not.toMatch(
        /Упоминание бота|Обновить карточку|Последнее обращение/,
      );
      expect(f.host.textContent).toContain(
        status === 401 ? 'Войдите с аккаунтом' : 'нет доступных бесед',
      );
      expect(f.count('chats')).toBe(1);
    } finally {
      f.close();
    }
  },
);

test('после скрытия вкладки требуется свежая проверка, сбой отличается от отсутствия записей', async () => {
  const f = cabinet();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const visibility = async (value: boolean) =>
    act(async () => {
      hidden.mockReturnValue(value);
      document.dispatchEvent(new Event('visibilitychange'));
    });
  try {
    await f.open();
    await visibility(true);
    expect(f.host.textContent).not.toContain('Упоминание бота');
    f.state.intercept = (q) => (q.operation === 'diagnostics' ? failure(503) : undefined);
    await visibility(false);
    expect(f.host.textContent).toContain('временно недоступны');
    expect(f.host.textContent).not.toMatch(/Нет доступной диагностики|Упоминание бота/);
    f.state.intercept = () => undefined;
    await f.click('Обновить карточку');
    expect(f.host.textContent).toContain('Упоминание бота');
    await f.click('Выйти');
    expect(f.host.textContent).not.toContain('Упоминание бота');
  } finally {
    f.close();
  }
});
