// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { test, expect, vi } from 'vitest';
import { MyReminders } from '../src/chats/MyReminders';
import { createCabinetClient } from '../src/shared/api';
import type { CabinetQuery } from '../../src/contracts/cabinet-bot';
import { GroupReminder } from '../src/chats/controls/GroupReminder';

test('счётчик поручения учитывает эмодзи, смена пояса требует сверки и сохраняет новую правку', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  const save = vi.fn();
  const data = {
    token: 'a'.repeat(43),
    mode: 'normal',
    timezone: 'Europe/Moscow',
    drafts: [],
  } as const;
  function render(timezone: string) {
    act(() => root.render(<GroupReminder data={{ ...data, drafts: [], timezone }} save={save} />));
  }
  function enter(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(
        field,
        value,
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  try {
    render(data.timezone);
    const field = node.querySelector('textarea')!;
    const when = node.querySelector('input')!;
    const submit = node.querySelector('button')!;
    const text = '🌲'.repeat(500);
    enter(field, text + 'я');
    enter(when, '2032-06-01T11:00');
    expect(node.textContent).toContain('501 / 500');
    expect(submit.disabled).toBe(true);
    enter(field, ' ' + text + ' ');
    expect(submit.disabled).toBe(false);
    enter(when, '2001-01-01T00:00');
    expect(submit.disabled).toBe(true);
    enter(when, '2032-06-01T11:00');
    render('UTC');
    expect(submit.disabled).toBe(true);
    act(() => node.querySelector('button')!.click());
    act(() => submit.click());
    expect(save.mock.calls[0]?.[0].text).toBe(text);
    enter(field, 'Другая встреча');
    act(() => {
      save.mock.calls[0]![3]();
    });
    expect(field.value).toBe('Другая встреча');
  } finally {
    act(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

test('личное расписание, отказ от отмены и повторная сверка после потери ответа', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const requests: CabinetQuery[] = [];
  const item = {
    kind: 'private',
    chatId: 'vk:11',
    generation: 1,
    id: 5,
    title: null,
    author: 'vk:11',
    name: null,
    mine: true,
    text: 'Взять документы',
    dueAt: Date.UTC(2032, 6, 25, 7),
    timezone: 'Europe/Moscow',
    expiresAt: null,
    state: 'pending',
    version: 'a'.repeat(43),
  };
  const client = createCabinetClient(
    new URL('https://localhost'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const q = JSON.parse(String(init?.body)) as CabinetQuery;
      requests.push(q);
      if (q.operation === 'watch')
        return Response.json({
          topic: 'mine',
          cursor: 'x'.repeat(43),
          changes: { settings: 's'.repeat(43) },
        });
      if (q.operation === 'my_reminders') return Response.json({ items: [item] });
      if (q.operation === 'local_prepare')
        return Response.json({ result: 'prepared', proof: 'a'.repeat(32) });
      if (q.operation === 'local_change') {
        Object.assign(item, { text: null, state: 'cancelled' });
        throw Error('обрыв');
      }
      if (q.operation === 'local_receipt') return Response.json({ result: 'done', proof: null });
      throw Error('Неожиданный запрос');
    },
  );
  const click = (selector: string, label: string) =>
    act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>(selector)]
        .find((b) => b.textContent === label)!
        .click(),
    );
  try {
    await act(async () =>
      root.render(<MyReminders client={client} view="local" denied={vi.fn()} />),
    );
    expect(requests.filter((q) => q.operation === 'my_reminders')).toHaveLength(1);
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    await act(async () => window.dispatchEvent(new Event('pageshow')));
    expect(requests.filter((q) => q.operation === 'my_reminders')).toHaveLength(1);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Обновить расписание"]')!.click(),
    );
    expect(requests.filter((q) => q.operation === 'my_reminders')).toHaveLength(2);
    expect(host.textContent).toContain('Взять документы');
    expect(host.textContent).toContain('10:00');
    await click('li button', 'Отменить отправку');
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('В личные сообщения');
    await click('[role=dialog] button', 'Оставить напоминание');
    expect(requests.filter((q) => q.operation === 'local_change')).toHaveLength(0);
    await click('li button', 'Отменить отправку');
    await click('[role=dialog] button', 'Отменить отправку');
    await click('button', 'Сверить результат');
    expect(requests.filter((q) => q.operation === 'local_change')).toHaveLength(1);
    expect(host.textContent).not.toContain('Взять документы');
    expect(host.textContent).toContain('Нет запланированных отправок');
  } finally {
    act(() => root.unmount());
    host.remove();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  }
});
