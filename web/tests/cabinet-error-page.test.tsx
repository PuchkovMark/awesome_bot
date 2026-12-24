// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { Cabinet } from '../src/app/Cabinet';
import { createCabinetClient } from '../src/shared/api';
import { SectionErrorBoundary } from '../src/shared/ui/SectionErrorBoundary';
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});
function host() {
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el, { onCaughtError: () => {} });
  const click = (label: string) =>
    act(async () =>
      [...el.querySelectorAll('button')].find((b) => b.textContent === label)!.click(),
    );
  return {
    el,
    root,
    click,
    async close() {
      await act(async () => root.unmount());
      el.remove();
    },
  };
}
test.each(['http://localhost/', 'http://localhost/mini?vk_app_id=42&sign=secret'])(
  'повтор после 503 и неверного 200, ноль и выход %s',
  async (address) => {
    const f = host();
    const row = {
      chatId: 'vk:2000000002',
      title: 'Закрытая группа',
      generation: 1,
      role: 'admin',
      todayMessages: null,
    };
    let n = 0;
    const client = createCabinetClient(new URL(address), vi.fn(), vi.fn(), async (path, init) => {
      if (path === '/api/auth/mini') return Response.json({ token: 'secret' });
      if (path === '/api/access') return Response.json({ role: 'local' });
      if (path === '/api/logout') return new Response(null, { status: 204 });
      const q = JSON.parse(String(init?.body));
      if (q.operation === 'watch') return Response.json({ cursor: 'one', changes: { list: 'a' } });
      if (q.operation !== 'member_chats') throw Error('unexpected');
      n++;
      if (n === 1) return Response.json({ error: 'secret' }, { status: 503 });
      if (n === 2) return Response.json({ chats: [row], next: null });
      if (n === 3) return Response.json({ chats: [{ ...row, todayMessages: 0 }], next: null });
      if (n === 4) return Response.json({ chats: [], next: null });
      return Response.json({ error: 'forbidden' }, { status: 403 });
    });
    // Проверяем ручные действия до очередного фонового запроса.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => f.root.render(<Cabinet client={client} />));
      expect(document.activeElement?.textContent).toBe('Произошла ошибка');
      expect(f.el.textContent).toContain('Выйти');
      await f.click('Повторить');
      expect(f.el.textContent).toContain('Не удалось загрузить список бесед');
      expect(f.el.textContent).not.toMatch(/Закрытая группа|secret/);
      await f.click('Повторить');
      expect(f.el.textContent).toMatch(/Закрытая группа.*UTC\) 0/);
      await f.click('Обновить список');
      expect(f.el.textContent).toContain('Нет бесед');
      await f.click('Обновить список');
      expect(f.el.textContent).not.toMatch(/Закрытая группа|Произошла ошибка/);
      expect(f.el.textContent).toContain('нет доступных бесед');
      expect(n).toBe(5);
    } finally {
      vi.useRealTimers();
      await f.close();
    }
  },
);
test('исключение оставляет возврат, повтор заново открывает содержимое без цикла', async () => {
  const f = host();
  let broken = true;
  function Content() {
    if (broken) throw Error('secret');
    return <p>Карточка</p>;
  }
  try {
    await act(async () =>
      f.root.render(
        <SectionErrorBoundary
          section="карточку диалога"
          navigation={<button>К списку диалогов</button>}
        >
          <Content />
        </SectionErrorBoundary>,
      ),
    );
    expect(f.el.textContent).toContain('К списку диалогов');
    expect(f.el.textContent).not.toContain('secret');
    await f.click('Повторить');
    expect(f.el.textContent).toContain('Произошла ошибка');
    broken = false;
    await f.click('Повторить');
    expect(f.el.textContent).toBe('Карточка');
  } finally {
    await f.close();
  }
});

test('ошибка карточки не скрывает выход, повтор восстанавливает только просмотр и сверку продолжения', async () => {
  const f = host();
  const row = {
    chatId: 'vk:2000000003',
    generation: 1,
    title: 'Зал',
    mode: 'normal',
    kind: 'group',
    enabled: true,
    revision: 2,
    platform: 'vk',
    state: 'active',
    reason: null,
    images: 0,
    web: 0,
    startedAt: null,
  };
  const slot = 'cabinet-command/continue/' + row.chatId + '/1';
  const calls: string[] = [];
  let broken = true;
  const client = createCabinetClient(
    new URL('http://localhost/'),
    vi.fn(),
    vi.fn(),
    async (path, init) => {
      if (path === '/api/access') return Response.json({ role: 'owner' });
      const q = JSON.parse(String(init?.body));
      calls.push(q.operation);
      if (q.operation === 'watch')
        return Response.json({
          cursor: 'one',
          changes: { list: 'a', settings: 'b', diagnostics: 'c' },
        });
      if (q.operation === 'chats')
        return Response.json({ chats: [row], next: null, day: 0, through: 10 });
      if (q.operation === 'command_status') return Response.json({ state: 'done' });
      if (q.operation === 'diagnostics')
        return Response.json({
          delivered: null,
          latest: broken ? { media: null, reason: 'secret', at: 1 } : null,
        });
      return Response.json({ error: 'unavailable' }, { status: 503 });
    },
  );
  try {
    await act(async () => f.root.render(<Cabinet client={client} />));
    await act(async () => f.el.querySelector<HTMLButtonElement>('.chat-row')!.click());
    await f.click('Диагностика');
    expect(f.el.textContent).toContain('Произошла ошибка');
    expect(f.el.textContent).not.toContain('secret');
    expect(f.el.textContent).toContain('Выйти');
    expect(f.el.textContent).toContain('К списку диалогов');
    broken = false;
    sessionStorage.setItem(
      slot,
      JSON.stringify({
        operation: 'continue_chat',
        chatId: row.chatId,
        generation: 1,
        revision: 1,
        requestId: 'continued',
      }),
    );
    await f.click('Повторить');
    expect(f.el.textContent).toContain('Последний подтверждённый ответ');
    await f.click('Подключение');
    expect(f.el.textContent).toContain('Изменение сохранено.');
    expect(calls.filter((op) => op === 'command_status')).toHaveLength(1);
    expect(
      calls.every((op) =>
        ['watch', 'chats', 'command_status', 'diagnostics', 'budget', 'settings'].includes(op),
      ),
    ).toBe(true);
    expect(sessionStorage.getItem(slot)).toBeNull();
  } finally {
    sessionStorage.removeItem(slot);
    await f.close();
  }
});
