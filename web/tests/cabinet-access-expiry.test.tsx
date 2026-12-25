// @vitest-environment jsdom
import { ChatList } from '../src/chats/ChatList';
import { LocalChats } from '../src/chats/LocalChats';
import { controls } from './control-fixture';
import { group } from './overview-fixture';
import type { CabinetQuery, CabinetTarget } from '../../src/contracts/cabinet-bot';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCabinetClient } from '../src/shared/api';
import { useCabinetWatch } from '../src/shared/live/useCabinetWatch';
import { AccessGate } from '../src/shared/live/AccessGate';
import type { Editor, View } from '../src/shared/local-route';
import type { CabinetWatch } from '../../src/contracts/cabinet-live';
import { refreshKeys } from '../../src/contracts/cabinet-refresh';
import { Dialog } from '@mui/material';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function response(q: CabinetWatch, id = 's', session = 'a') {
  const changes = Object.fromEntries(refreshKeys(q.topic!).map((k) => [k, id.repeat(43)]));
  return Response.json({
    topic: q.topic,
    cursor: id.repeat(43),
    changes,
    ...(session && { guard: session.repeat(43) }),
  });
}
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
async function mount(section: Editor | 'mine', dialog = false) {
  const host = document.body.appendChild(document.createElement('div')),
    root = createRoot(host);
  const denied = vi.fn();
  const calls: CabinetWatch[] = [];
  const pending = Promise.withResolvers<Response>();
  const request = vi.fn(async (q: CabinetWatch) => response(q));
  const client = createCabinetClient(new URL(location.href), vi.fn(), vi.fn(), async (_, init) => {
    const q: CabinetWatch = JSON.parse(String(init?.body));
    calls.push(q);
    return request(q);
  });
  function Screen({ generation, view }: { generation: number; view: View }) {
    const watch = useCabinetWatch(
      client,
      view,
      section === 'mine' ? undefined : { chatId: 'vk:2000000010', generation },
      denied,
      section,
    );
    return (
      <AccessGate watch={watch}>
        <input defaultValue="Черновик" />
        {dialog && <Dialog open>Подтвердить действие</Dialog>}
      </AccessGate>
    );
  }
  const render = (generation = 1, view: View = 'local') =>
    act(async () => root.render(<Screen generation={generation} view={view} />));
  await render();
  return {
    host,
    calls,
    request,
    denied,
    render,
    pending,
    async close() {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}
test.each(['rights', 'welcome', 'pins', 'passport', 'behavior', 'reminders', 'mine'] as const)(
  '%s сверяет доступ без повторной загрузки и закрывается сразу после отказа',
  async (section) => {
    const f = await mount(section);
    try {
      const input = f.host.querySelector('input')!;
      input.focus();
      input.value = 'Не потерять';
      await advance(9999);
      expect(f.calls).toHaveLength(1);
      await advance(1);
      expect(f.calls).toHaveLength(2);
      expect(f.calls.every((c) => c.guard && !c.cursor)).toBe(true);
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe('Не потерять');
      f.request.mockResolvedValueOnce(new Response(null, { status: 403 }));
      await advance(10000);
      expect(f.denied).toHaveBeenCalledOnce();
      expect(f.host.querySelector('input')).toBeNull();
    } finally {
      await f.close();
    }
  },
);

test.each(['rights', 'memory', 'polls'] as const)(
  '%s убирает форму и диалог на 15 000 мс, поздний успех не открывает их',
  async (section) => {
    const f = await mount(section, true);
    try {
      f.request.mockReturnValueOnce(f.pending.promise);
      await advance(14999);
      expect(f.calls).toHaveLength(2);
      expect(!!f.calls[1]!.cursor).toBe(section !== 'rights');
      expect(document.querySelector('[role=dialog]')).not.toBeNull();
      await advance(1);
      expect(f.host.textContent).toContain('Не удалось проверить доступ');
      expect(document.querySelector('[role=dialog]')).toBeNull();
      await act(async () => f.pending.resolve(response(f.calls[1]!)));
      expect(f.host.querySelector('input')).toBeNull();
      await act(async () => f.host.querySelector('button')!.click());
      expect(f.host.querySelector('input')).not.toBeNull();
    } finally {
      await f.close();
    }
  },
);

test.each([false, true])(
  'после паузы восстанавливает поле, учитывая самостоятельный переход к другой кнопке (%s)',
  async (moved) => {
    const f = await mount('rights');
    const button = document.body.appendChild(document.createElement('button'));
    try {
      const input = f.host.querySelector('input')!;
      input.focus();
      input.value = 'Анна';
      await act(async () => {
        window.dispatchEvent(new Event('pagehide'));
      });
      input.blur();
      f.request.mockReturnValueOnce(f.pending.promise);
      await act(async () => {
        window.dispatchEvent(new Event('pageshow'));
      });
      expect(input.closest('[inert]')).not.toBeNull();
      if (moved) button.focus();
      await act(async () => f.pending.resolve(response(f.calls[1]!)));
      expect(document.activeElement).toBe(moved ? button : input);
      expect(input.value).toBe('Анна');
    } finally {
      button.remove();
      await f.close();
    }
  },
);

test('скрытая вкладка приостанавливает запросы до свежего подтверждения и игнорирует предыдущее поколение', async () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const f = await mount('rights');
  try {
    const input = f.host.querySelector('input')!;
    hidden.mockReturnValue(true);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await advance(30000);
    expect(f.calls).toHaveLength(1);
    f.request.mockReturnValueOnce(f.pending.promise);
    hidden.mockReturnValue(false);
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(input.closest('[inert][aria-hidden="true"]')).not.toBeNull();
    await f.render(2, 'owner');
    expect(f.host.contains(input)).toBe(false);
    expect(f.calls.at(-1)).toMatchObject({ generation: 2, view: 'owner' });
    await act(async () => f.pending.resolve(new Response(null, { status: 403 })));
    expect(f.denied).not.toHaveBeenCalled();
    f.request.mockImplementationOnce(async (q) => response(q, 's', 'b'));
    await advance(10000);
    expect(f.denied).toHaveBeenCalledWith(expect.objectContaining({ reason: 'sign_in_required' }));
    expect(f.host.querySelector('input')).toBeNull();
  } finally {
    await f.close();
  }
});
test('смена круга групп убирает расписание до явного обновления', async () => {
  const f = await mount('mine');
  try {
    f.request.mockImplementationOnce(async (q) => response(q, 't'));
    await advance(10000);
    expect(f.host.querySelector('input')).toBeNull();
    expect(f.host.textContent).toContain('Обновить расписание');
  } finally {
    await f.close();
  }
});
test('ответ без подтверждения новой версии не продлевает доступ', async () => {
  const f = await mount('rights');
  try {
    f.request.mockImplementationOnce(async (q) => response(q, 's', ''));
    await advance(10000);
    expect(f.host.querySelector('input')).toBeNull();
    expect(f.host.textContent).toContain('Не удалось проверить доступ');
  } finally {
    await f.close();
  }
});

function editorFixture(view: View, section: 'passport' | 'polls' | 'reminders') {
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const calls: CabinetQuery[] = [];
  const state = {
    session: 'a',
    role: 'r',
    generation: 1,
    status: 200,
    chatId: group.chatId as CabinetTarget['chatId'],
    view,
    revision: 0,
    mode: 'buttons',
    timezone: controls.timezone,
  };
  const hold = vi.fn<() => Promise<Response> | undefined>();
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  const create = () =>
    createCabinetClient(new URL(location.href), vi.fn(), vi.fn(), async (_, init) => {
      const q: CabinetQuery = JSON.parse(String(init?.body));
      calls.push(q);
      const { session, role, generation, status, chatId, revision } = state;
      if (q.operation === 'watch')
        return (
          hold() ?? (status === 200 ? response(q, role, session) : new Response(null, { status }))
        );
      if (q.operation === 'group_reminders') return Response.json({ items: [] });
      if (q.operation.endsWith('_prepare'))
        return Response.json({ result: 'prepared', proof: 'a'.repeat(32) });
      if (q.operation.endsWith('_change')) return new Response(null, { status: 503 });
      if (q.operation === 'chats') {
        const { title } = group;
        return Response.json({
          day: 0,
          through: 3600000,
          next: null,
          chats: [
            {
              chatId,
              title,
              generation,
              revision: 1,
              kind: 'group',
              platform: 'vk',
              enabled: true,
              state: 'active',
              reason: null,
              mode: 'normal',
              images: 0,
              web: 0,
              startedAt: null,
            },
          ],
        });
      }
      if (q.operation === 'member_chats')
        return Response.json({ chats: [{ ...group, generation, chatId }], next: null });
      if (q.operation === 'owner_controls' || q.operation === 'local_controls')
        return Response.json({
          ...controls,
          pollMode: state.mode,
          timezone: state.timezone,
          passport: controls.passport.map((row) => ({ ...row, revision })),
        });
      throw Error('Лишний запрос');
    });
  let client = create();
  const access = vi.fn(),
    navigate = vi.fn();
  const render = async () => {
    const { chatId, generation, view } = state;
    const route = { chatId, generation, section } as const;
    await act(async () =>
      root.render(
        view === 'owner' ? (
          <ChatList
            route={{ ...route, view }}
            client={client}
            navigate={navigate}
            access={access}
          />
        ) : (
          <LocalChats route={route} client={client} navigate={navigate} access={access} />
        ),
      ),
    );
    await act(() => vi.dynamicImportSettled());
  };
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === text)!;
  const retry = () => act(async () => button('Повторить').click());
  const network = (connected: boolean) =>
    act(async () => {
      online.mockReturnValue(connected);
      window.dispatchEvent(new Event(connected ? 'online' : 'offline'));
    });
  return {
    calls,
    host,
    state,
    render,
    access,
    navigate,
    button,
    network,
    retry,
    hold,
    replaceClient() {
      client = create();
    },
    async close() {
      await act(async () => root.unmount());
      host.remove();
      sessionStorage.clear();
    },
  };
}
test.each(['owner', 'local'] as const)(
  'черновик паспорта после временного сбоя привязан к проверенному доступу · %s',
  async (view) => {
    const { calls, host, state, render, access, navigate, button, network, retry, close } =
      editorFixture(view, 'passport');
    const field = () => host.querySelector('textarea');
    function change() {
      const input = field()!;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
          input,
          'Моя правка',
        );
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    try {
      await render();
      expect(field()?.value).toBe('Тишина');
      change();
      await advance(10000);
      expect(calls.filter((q) => q.operation.endsWith('_controls'))).toHaveLength(1);
      await network(false);
      expect(field()).toBeNull();
      expect(host.textContent).not.toContain('Моя правка');
      // Когда шапка скрыта, верхний отступ VK получает первое сообщение об ошибке.
      expect(host.querySelector('[role="alert"]:first-child')?.textContent).toContain(
        'Не удалось проверить доступ',
      );
      expect(host.querySelector('[data-unsaved="true"]')).not.toBeNull();
      await network(true);
      expect(field()?.value).toBe('Моя правка');
      expect(host.textContent).toContain('Черновик восстановлен');
      state.status = 503;
      await advance(10000);
      await retry();
      expect(field()).toBeNull();
      expect(host.textContent).toContain('Не удалось проверить доступ');
      state.status = 200;
      state.revision++;
      await retry();
      expect(field()?.value).toBe('Моя правка');
      expect(button('Сохранить').disabled).toBe(true);
      expect(host.textContent).toContain('Новая версия');
      expect(
        JSON.stringify(sessionStorage) + JSON.stringify(localStorage) + location.href,
      ).not.toContain('Моя правка');
      for (const boundary of ['роль', 'сессия', 'поколение']) {
        change();
        state.status = 503;
        await advance(10000);
        expect(field()).toBeNull();
        state.status = 200;
        if (boundary === 'роль') state.role = 'c';
        if (boundary === 'сессия') state.session = 'b';
        if (boundary === 'поколение') {
          state.generation++;
          state.role = 'd';
          await render();
        } else await retry();
        expect(field()?.value, boundary).toBe('Тишина');
      }
      change();
      state.status = 403;
      await advance(10000);
      expect(field()).toBeNull();
      expect(view === 'owner' ? access : navigate).toHaveBeenCalled();
      expect(calls.filter((q) => 'requestId' in q)).toHaveLength(0);
    } finally {
      await close();
    }
  },
);
function enter(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
for (const view of ['owner', 'local'] as const) {
  test.each(['polls', 'reminders'] as const)(
    'ввод до отправки · ' + view + ' · %s',
    async (section) => {
      const { calls, host, state, render, button, network, retry, close, hold, replaceClient } =
        editorFixture(view, section);
      const poll = section === 'polls';
      const title = () =>
        host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
          poll ? 'input[type=text]' : 'textarea',
        );
      const at = () => host.querySelector<HTMLInputElement>('input[type=datetime-local]');
      const submit = () => button(poll ? 'Опубликовать опрос' : 'Назначить напоминание');
      const click = (label: string) => act(async () => button(label).click());
      const draft = 'Сбор в клубе';
      const when = '2032-07-22T12:00';
      async function start() {
        await click(poll ? 'Новый опрос' : 'Назначить всем');
        enter(title()!, draft);
        if (poll) enter(host.querySelector('textarea')!, 'Утром\nВечером');
        enter(at()!, when);
      }
      function restored() {
        expect(title()?.value).toBe(draft);
        expect(at()?.value).toBe(when);
        if (poll) expect(host.querySelector('textarea')?.value).toBe('Утром\nВечером');
        expect(host.textContent).toContain('Черновик восстановлен');
        expect(document.querySelector('[role=dialog]')).toBeNull();
      }
      const tick = () => advance(poll ? 100 : 10000);
      try {
        await render();
        await start();
        await tick();
        expect(calls.filter((q) => q.operation.endsWith('_controls'))).toHaveLength(1);
        await act(async () => submit().click());
        expect(document.querySelector('[role=dialog]')).not.toBeNull();
        await network(false);
        expect(title()).toBeNull();
        expect(document.querySelector('[role=dialog]')).toBeNull();
        expect(host.textContent).not.toContain(draft);
        expect(host.querySelector('[data-unsaved=true]')).not.toBeNull();
        const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
        await click('К списку');
        expect(confirm).toHaveBeenCalledOnce();
        const wait = Promise.withResolvers<Response>();
        hold.mockReturnValueOnce(wait.promise);
        await network(true);
        expect(title()).toBeNull();
        await act(async () =>
          wait.resolve(response(calls.at(-1) as CabinetWatch, state.role, state.session)),
        );
        restored();
        state.status = 503;
        await tick();
        expect(title()).toBeNull();
        state.status = 200;
        if (poll) state.mode = 'public';
        else state.timezone = 'UTC';
        await retry();
        restored();
        expect(submit().disabled).toBe(true);
        await click('Параметры проверены');
        if (poll) {
          expect(submit().disabled).toBe(true);
          await act(async () =>
            host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click(),
          );
        }
        expect(submit().disabled).toBe(false);
        expect(
          JSON.stringify(sessionStorage) + JSON.stringify(localStorage) + decodeURI(location.href),
        ).not.toContain(draft);
        expect(calls.filter((q) => q.operation.endsWith('_change'))).toHaveLength(0);
        for (const boundary of ['роль', 'сессия', 'пользователь', 'режим', 'беседа', 'поколение']) {
          state.status = 503;
          await tick();
          expect(title()).toBeNull();
          state.status = 200;
          if (boundary === 'роль') state.role = 'd';
          if (boundary === 'сессия') state.session = 'b';
          if (boundary === 'пользователь') replaceClient();
          if (boundary === 'режим') state.view = state.view === 'owner' ? 'local' : 'owner';
          if (boundary === 'беседа') {
            state.chatId = 'vk:2000000023';
            state.role = 'e';
          }
          if (boundary === 'поколение') {
            state.generation++;
            state.role = 'f';
          }
          if (boundary === 'роль' || boundary === 'сессия') await retry();
          else await render();
          expect(title(), boundary).toBeNull();
          expect(host.querySelector('[data-unsaved=true]'), boundary).toBeNull();
          expect(
            button(poll ? 'Новый опрос' : 'Назначить всем'),
            boundary + ' ' + host.textContent,
          ).toBeDefined();
          await start();
        }
        await click(poll ? 'Закрыть форму' : 'Сбросить ввод');
        if (poll) {
          expect(title()?.value).toBe(draft);
          confirm.mockReturnValue(true);
          await click('Закрыть форму');
        }
        expect(host.querySelector('[data-unsaved=true]')).toBeNull();
        await network(false);
        await network(true);
        expect(title()).toBeNull();
        await start();
        state.status = 403;
        await tick();
        expect(title()).toBeNull();
        expect(host.querySelector('[data-unsaved=true]')).toBeNull();
        expect(calls.filter((q) => q.operation.endsWith('_change'))).toHaveLength(0);
      } finally {
        await close();
      }
    },
  );
}
test.each(['polls', 'reminders'] as const)(
  'после отправки остаётся квитанция, без повторной отправки · %s',
  async (section) => {
    const { calls, host, render, button, network, close } = editorFixture('local', section);
    const poll = section === 'polls';
    try {
      await render();
      await act(async () => button(poll ? 'Новый опрос' : 'Назначить всем').click());
      if (poll) enter(host.querySelector('input[type=text]')!, 'Где встречаемся?');
      enter(host.querySelector('textarea')!, poll ? 'Утром\nВечером' : 'Встреча');
      enter(host.querySelector('input[type=datetime-local]')!, '2032-07-22T12:00');
      await act(async () => button(poll ? 'Опубликовать опрос' : 'Назначить напоминание').click());
      await act(async () =>
        [...document.querySelectorAll('dialog button,[role=dialog] button')]
          .find(
            (b): b is HTMLButtonElement => b.textContent === (poll ? 'Опубликовать' : 'Назначить'),
          )!
          .click(),
      );
      await network(false);
      await network(true);
      expect(host.querySelector('textarea')).toBeNull();
      expect(host.textContent).toContain('Сверить');
      expect(calls.filter((q) => q.operation.endsWith('_change'))).toHaveLength(1);
    } finally {
      await close();
    }
  },
);
