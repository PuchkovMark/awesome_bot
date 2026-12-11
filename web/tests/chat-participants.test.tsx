// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MemberQuery, MemberReport } from '../../src/contracts/cabinet-participants';
import { metricsWindow } from '../../src/core/chat-request-metrics';
import { createCabinetClient } from '../src/api';
import { ChatParticipants } from '../src/ChatParticipants';

const chat = { chatId: 'vk:2000000001', generation: 1 } as const;
const through = Date.UTC(2026, 11, 11, 18, 30);
const people = Array.from({ length: 62 }, (_, i) => ({
  user: `vk:${i + 1}` as const,
  name: 'Участник ' + (i + 1),
  messages: i,
  requests: i === 0 ? null : 0,
  lastMessage: Date.UTC(2026, 9, 30, 13),
  model: null,
  generator: null,
}));

function report(q: Extract<MemberQuery, { operation: 'members' }>): MemberReport {
  const window = metricsWindow(q.period, through);
  const start = q.after ? people.findIndex((p) => p.user === q.after) + 1 : 0;
  return {
    ...window,
    people: 200,
    snapshotAt: through,
    rosterComplete: true,
    coverage: { movements: 'partial', messages: 'complete', requests: 'none', tokens: 'none' },
    starts: { movements: window.from, messages: window.from, requests: through, tokens: through },
    total: null,
    intervals: [],
    members: people.slice(start, start + 50),
    next: people.length > start + 50 ? people[start + 49]!.user : null,
    points: window.points.map((at, i) => ({
      at,
      coverage: i === 0 ? 'none' : i === 1 ? 'partial' : 'complete',
      joined: i === 0 ? null : 0,
      departed: i === 0 ? null : i === 1 ? 2 : 0,
    })),
  };
}
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(() => vi.unstubAllGlobals());

test('страницы идут по участникам отчёта, смена размера и периода возвращает в начало', async () => {
  const queries: MemberQuery[] = [];
  const client = createCabinetClient(
    new URL('http://localhost'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const q = JSON.parse(String(init?.body));
      queries.push(q);
      return Response.json(report(q));
    },
  );
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  const button = (label: string) =>
    el.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')!;
  const rows = () => el.querySelectorAll<HTMLTableRowElement>('tbody tr');
  try {
    await act(async () =>
      root.render(<ChatParticipants client={client} chat={chat} view="local" />),
    );
    await act(() => vi.dynamicImportSettled());
    expect(rows()).toHaveLength(10);
    expect(rows()[0]!.cells[1]!.textContent).toBe('0');
    expect(rows()[0]!.cells[2]!.textContent).toBe('Нет данных');
    await act(async () => button('Подробности об участнике Участник 1').click());
    expect(el.querySelector('.member-expanded time')?.getAttribute('datetime')).toBe(
      '2026-10-30T13:00:00.000Z',
    );
    await act(async () => button('Следующая страница').click());
    expect(rows()[0]!.textContent).toContain('Участник 11');
    expect(queries).toHaveLength(1);

    const select = el.querySelector('select')!;
    await act(async () => {
      select.value = '50';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(rows()).toHaveLength(50);
    await act(async () => button('Следующая страница').click());
    expect(queries.at(-1)).toMatchObject({ after: 'vk:50' });
    expect(rows()).toHaveLength(12);
    expect(rows()[0]!.textContent).toContain('Участник 51');
    expect(el.querySelector('nav')!.textContent).toContain('51–62 из 62');
    expect(button('Следующая страница').disabled).toBe(true);
    await act(async () => button('Предыдущая страница').click());
    expect(rows()).toHaveLength(50);
    expect(button('Предыдущая страница').disabled).toBe(true);
    await act(async () => button('Следующая страница').click());
    for (const [title, period, grain] of [
      ['Месяц', 'month', 'Дни'],
      ['Год', 'year', 'Месяцы'],
      ['День', 'today', 'Часы'],
    ] as const) {
      await act(async () =>
        Array.from(el.querySelectorAll('button'))
          .find((b) => b.textContent === title)!
          .click(),
      );
      expect(queries.at(-1)).toEqual({ operation: 'members', ...chat, view: 'local', period });
      expect(el.querySelector('.movement-axis')?.textContent).toContain(grain);
      expect(el.querySelector('.member-period-note strong')?.textContent).toContain('18:30');
      expect(rows()[0]!.textContent).toContain('Участник 1');
    }
    expect(el.querySelector('.member-coverage')?.textContent).not.toContain('Сообщения');
    expect(el.querySelector('.movement-column.none .joined')).toBe(null);
    expect(el.querySelector<HTMLElement>('.movement-column.complete .joined')?.style.height).toBe(
      '0%',
    );
    const slider = el.querySelector<HTMLInputElement>('input[type=range]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '1');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(slider.getAttribute('aria-valuetext')).toContain(
      'Вступили 0 · Ушли 2 · Неполные данные',
    );
  } finally {
    await act(async () => root.unmount());
    el.remove();
  }
});
