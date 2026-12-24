// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { ChatReconnection } from '../src/chats/settings/ChatReconnection';
import { useResetReceipt } from '../src/chats/settings/useResetReceipt';
import { useChatCommand } from '../src/chats/settings/useChatCommand';
import { createCabinetClient } from '../src/shared/api';
import type { CabinetChat, CabinetQuery } from '../../src/contracts/cabinet-bot';
const chat: CabinetChat = {
  chatId: 'vk:2000000001',
  generation: 1,
  revision: 3,
  title: 'Группа',
  kind: 'group',
  platform: 'vk',
  mode: 'normal',
  state: 'uncertain',
  reason: 'first_seen',
  enabled: true,
  images: 0,
  web: 0,
  startedAt: null,
};
const ticket = crypto.randomUUID();
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});
function fixture(mini = false, lose = false) {
  const calls: string[] = [];
  let result = 'shown';
  const client = createCabinetClient(
    new URL(mini ? 'http://localhost/mini' : 'http://localhost/'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const q: CabinetQuery = JSON.parse(String(init?.body));
      calls.push(q.operation);
      if (q.operation === 'continue_chat') return Response.json({ state: 'done' });
      if (q.operation === 'confirm_reset' || q.operation === 'cancel_reset') {
        result = q.operation === 'confirm_reset' ? 'confirmed' : 'cancelled';
        if (lose) throw Error('нет связи');
      }
      return Response.json({
        state: q.operation === 'prepare_reset' ? 'prepared' : result,
        ticket,
        expiresAt: 123,
      });
    },
  );
  const el = document.body.appendChild(document.createElement('div')),
    root = createRoot(el);
  function Host() {
    const command = useChatCommand(client, chat, vi.fn(), 'continue');
    return (
      <ChatReconnection
        receipt={useResetReceipt(client, chat)}
        command={command}
        client={client}
        chat={chat}
        refresh={vi.fn()}
      />
    );
  }
  const render = (key = 0) => act(async () => root.render(<Host key={key} />));
  const click = (label: string) =>
    act(async () =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === label)!.click(),
    );
  return {
    el,
    render,
    click,
    calls,
    async close() {
      await act(async () => root.unmount());
      el.remove();
    },
  };
}
function blocked(): never {
  throw new DOMException('Запрещено', 'SecurityError');
}
test.each([true, false])(
  'хранилище недоступно, после восстановления можно продолжить, Mini Apps %s',
  async (mini) => {
    const f = fixture(mini);
    try {
      const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
      await f.render();
      expect(f.el.textContent).toContain('Подключение обнаружено впервые');
      expect(f.el.textContent).toContain('Хранилище вкладки недоступно');
      expect(f.calls).toEqual([]);
      spy.mockRestore();
      await f.click('Проверить состояние');
      expect(f.calls).toEqual([]);
      await f.click('Продолжить');
      expect(f.calls).toEqual(['continue_chat']);
    } finally {
      await f.close();
    }
  },
);
test('отказ сохранения ключа или билета не отправляет соответствующее действие', async () => {
  const f = fixture();
  try {
    await f.render();
    const first = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    await f.click('Начать заново');
    expect(f.calls).toEqual([]);
    expect(f.el.textContent).toContain('Сброс не отправлен');
    first.mockRestore();
    await f.click('Начать заново');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
    await f.click('Подтвердить сброс');
    await f.click('Отменить сброс');
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('Сброс не отправлен');
    expect(f.calls).toEqual(['prepare_reset', 'show_reset']);
    await f.click('Вернуться к беседе');
  } finally {
    await f.close();
  }
});
test('скрытый сброс можно открыть снова или явно отменить без нового запроса', async () => {
  const f = fixture();
  try {
    await f.render();
    await f.click('Начать заново');
    await f.click('Вернуться к беседе');
    expect(f.el.textContent).toContain('Сброс не подтверждён');
    await f.click('Вернуться к решению');
    expect(document.querySelector('[role=dialog]')).not.toBeNull();
    await f.click('Вернуться к беседе');
    expect(f.calls).toEqual(['prepare_reset', 'show_reset']);
    await f.click('Отменить сброс');
    expect(f.calls).toEqual(['prepare_reset', 'show_reset', 'cancel_reset']);
  } finally {
    await f.close();
  }
});
test.each(['Подтвердить сброс', 'Отменить сброс'])(
  'потеря ответа, отказ удаления, повторное открытие после решения «%s»',
  async (choice) => {
    const f = fixture(true, true);
    try {
      await f.render();
      await f.click('Начать заново');
      const spy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(blocked);
      await f.click(choice);
      const expected =
        choice === 'Отменить сброс' ? 'Сброс отменён' : 'Создание нового подключения подтверждено';
      expect(f.el.textContent).toContain(expected);
      spy.mockRestore();
      await f.render(1);
      expect(f.el.textContent).toContain(expected);
      expect(f.calls).toEqual([
        'prepare_reset',
        'show_reset',
        choice === 'Отменить сброс' ? 'cancel_reset' : 'confirm_reset',
        'reset_status',
        'reset_status',
      ]);
    } finally {
      await f.close();
    }
  },
);
test('чужая цель в хранилище не разрешает запрос', async () => {
  const f = fixture();
  try {
    sessionStorage.setItem(
      'cabinet-reset-receipt/' + chat.chatId,
      JSON.stringify({
        ticket,
        chatId: 'vk:2000000002',
        generation: 1,
        revision: 1,
        requestId: 'test',
      }),
    );
    await f.render();
    expect(f.calls).toEqual([]);
    expect(f.el.textContent).toContain('Не удалось прочитать');
  } finally {
    await f.close();
  }
});

test('подтверждение остаётся в карточке при смене поколения', async () => {
  const { ChatDetails } = await import('../src/chats/ChatDetails');
  const el = document.body.appendChild(document.createElement('div')),
    root = createRoot(el);
  const decisions: string[] = [];
  const client = createCabinetClient(
    new URL('http://localhost/'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const q: CabinetQuery = JSON.parse(String(init?.body));
      if (
        q.operation === 'prepare_reset' ||
        q.operation === 'show_reset' ||
        q.operation === 'confirm_reset'
      ) {
        decisions.push(q.operation);
        return Response.json({
          state:
            q.operation === 'prepare_reset'
              ? 'prepared'
              : q.operation === 'show_reset'
                ? 'shown'
                : 'confirmed',
          ticket,
          expiresAt: 1,
        });
      }
      if (q.operation === 'reset_status') decisions.push(q.operation);
      return Response.json({ error: 'unavailable' }, { status: 503 });
    },
  );
  const render = (row: CabinetChat) =>
    act(async () =>
      root.render(
        <ChatDetails
          client={client}
          chat={row}
          setTab={vi.fn()}
          back={vi.fn()}
          refresh={vi.fn()}
          tab="details"
        />,
      ),
    );
  try {
    await render(chat);
    for (const label of ['Начать заново', 'Подтвердить сброс'])
      await act(async () =>
        [...document.querySelectorAll('button')].find((b) => b.textContent === label)!.click(),
      );
    expect(el.textContent).toContain('Создание нового подключения подтверждено');
    await render({ ...chat, generation: 2, state: 'active', reason: null });
    expect(el.textContent).toContain('Создание нового подключения подтверждено');
    expect(decisions).toEqual(['prepare_reset', 'show_reset', 'confirm_reset']);
  } finally {
    await act(async () => root.unmount());
    el.remove();
  }
});
