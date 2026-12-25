// @vitest-environment jsdom
import type { CabinetQuery } from '../../src/contracts/cabinet-bot';
import { ChatControls } from '../src/chats/controls/ChatControls';
import { controls } from './control-fixture';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemberRights } from '../src/chats/controls/MemberRights';
import type { RightsProps } from '../src/chats/controls/Restrictions';
import { test, expect, vi } from 'vitest';
import { localRoute, localHash } from '../src/shared/local-route';
import { createCabinetClient } from '../src/shared/api';
test('закладка управления и защита от неполного ответа', async () => {
  const target = { chatId: 'vk:2000000001', generation: 1 } as const;
  const route = { ...target, section: 'controls' } as const;
  expect(localRoute(localHash(route))).toEqual(route);
  const client = createCabinetClient(new URL('http://localhost/'), vi.fn(), vi.fn(), async () =>
    Response.json({ mode: 'normal' }),
  );
  await expect(client.detail({ ...target, operation: 'local_controls' })).rejects.toMatchObject({
    reason: 'unavailable',
  });
});

test('выбор тёзки переводит фокус на заголовок, возврат на строку сохраняется после обновления', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div')),
    root = createRoot(host);
  const data: RightsProps['data'] = {
    complete: true,
    moderation: true,
    restrictions: [],
    timezone: 'UTC',
    people: Array.from({ length: 120 }, (_, i) => ({
      name: 'Иван',
      user: `vk:${1000 + i}`,
      present: true,
      role: 'member',
      bot: 'none',
      kickable: true,
      mutable: true,
      canAssign: true,
    })),
  };
  const render = () =>
    act(async () => root.render(<MemberRights data={{ ...data }} save={vi.fn()} />));
  try {
    await render();
    const row = host.querySelector<HTMLElement>('[data-user="vk:1001"]')!;
    await act(async () => row.click());
    expect(document.activeElement?.textContent).toBe('Иван · vk:1001');
    const back = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent === 'Все ограничения беседы',
    )!;
    await act(async () => back.focus());
    await render();
    expect(document.activeElement).toBe(back);
    await act(async () => back.click());
    expect(document.activeElement).toBe(row);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test.each(['фильтр', 'страница'])(
  'опросы · %s · при ошибке повторяется только выбранное чтение',
  async (kind) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const chat = { chatId: 'vk:2000000001', generation: 1, title: 'Клуб' } as const;
    const filter = kind === 'фильтр';
    const denied = vi.fn();
    const reads = vi.fn<() => Promise<Response>>();
    const queries: CabinetQuery[] = [];
    const page = (title: string, count = 1, closed = false) =>
      Response.json({
        ...controls,
        pollMode: 'buttons',
        polls: Array.from({ length: count }, (_, i) => ({
          id: 100 - i,
          title: title + ' ' + (i + 1),
          options: ['Да', 'Нет'],
          counts: [2, 1],
          mine: false,
          deadline: null,
          closed,
          revision: 1,
        })),
      });
    const client = createCabinetClient(
      new URL(location.href),
      vi.fn(),
      vi.fn(),
      async (_, init) => {
        const q: CabinetQuery = JSON.parse(String(init?.body));
        queries.push(q);
        if (q.operation !== 'local_controls') throw Error('Лишний запрос');
        return reads();
      },
    );
    const button = (label: string) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;
    const click = (label: string) => act(async () => button(label).click());
    const choose = (value: string) =>
      act(async () => {
        const field = host.querySelector<HTMLInputElement>('.MuiSelect-nativeInput')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          field,
          value,
        );
        field.dispatchEvent(new Event('change', { bubbles: true }));
      });
    const select = () => (filter ? choose('closed') : click('Следующая страница'));
    const error = () => new Response(null, { status: 503 });
    const slow = Promise.withResolvers<Response>();
    const retry = Promise.withResolvers<Response>();
    const late = Promise.withResolvers<Response>();
    reads
      .mockResolvedValueOnce(page('Начало', 26))
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(retry.promise)
      .mockResolvedValueOnce(page('Новый список', 1, filter))
      .mockResolvedValueOnce(page('Начало', 26))
      .mockReturnValueOnce(late.promise)
      .mockResolvedValueOnce(page('Актуальный'))
      .mockResolvedValueOnce(error())
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    const expected = { closed: filter, before: filter ? null : 76 };
    try {
      await act(async () =>
        root.render(
          <ChatControls chat={chat} view="local" section="polls" denied={denied} client={client} />,
        ),
      );
      expect(host.textContent).toContain('Начало 1');
      await click('Новый опрос');
      const question = host.querySelector<HTMLInputElement>('input[type=text]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          question,
          'Ваш выбор?',
        );
        question.dispatchEvent(new Event('input', { bubbles: true }));
        question.focus();
      });
      const panel = host.querySelector<HTMLElement>('[aria-label="Список опросов"]')!;
      Object.defineProperty(panel, 'offsetHeight', { value: 226 });
      await select();
      expect(panel.getAttribute('aria-busy')).toBe('true');
      expect(panel.isConnected).toBe(true);
      expect(getComputedStyle(panel).minHeight).toBe('226px');
      expect(queries.at(-1)).toMatchObject({ polls: expected });
      expect(host.textContent).toContain('Загружаем опросы');
      expect(host.textContent).not.toContain('Начало 1');
      await act(async () => slow.resolve(error()));
      expect(panel.getAttribute('aria-busy')).toBe('false');
      const message = filter
        ? 'Не удалось загрузить завершённые опросы'
        : 'Не удалось загрузить страницу';
      expect(host.textContent).toContain(message);
      expect(host.textContent).not.toMatch(/Загружаем опросы|последней успешной загрузки/u);
      expect(question.matches(':disabled')).toBe(false);
      expect(host.querySelector('[role=combobox]')?.textContent).toBe(
        filter ? 'Завершённые' : 'Открытые',
      );
      const again = button('Повторить');
      await act(async () => {
        again.focus();
        again.click();
        again.click();
      });
      expect(host.textContent).toContain('Загружаем опросы');
      expect(queries).toHaveLength(3);
      expect(queries.at(-1)).toMatchObject({ polls: expected });
      await act(async () => retry.resolve(error()));
      expect(host.textContent).toContain(message);
      await click('Повторить');
      expect(queries).toHaveLength(4);
      expect(host.textContent).toContain('Новый список 1');
      expect(host.contains(document.activeElement)).toBe(true);
      if (filter) await choose('open');
      else await click('Предыдущая страница');
      expect(queries.at(-1)).toMatchObject({ polls: { before: null, closed: false } });
      await select();
      await choose(filter ? 'open' : 'closed');
      expect(host.textContent).toContain('Актуальный 1');
      await act(async () => late.resolve(page('Запоздалый')));
      expect(host.textContent).not.toContain('Запоздалый');
      expect(host.querySelector('input[type=text]')).toBe(question);
      expect(question.value).toBe('Ваш выбор?');
      await act(async () =>
        host.querySelector<HTMLButtonElement>('button[aria-label="Обновить опросы"]')!.click(),
      );
      expect(host.textContent).toContain('Показаны данные последней успешной загрузки');
      expect(host.textContent).toContain('Актуальный 1');
      await click('Повторить');
      expect(denied).toHaveBeenCalledOnce();
      expect(host.textContent).not.toContain('Актуальный 1');
      expect(host.contains(question)).toBe(false);
      expect(queries).toHaveLength(9);
      expect(queries.every((q) => q.operation === 'local_controls')).toBe(true);
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);
