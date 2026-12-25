// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { MemberQuery, MemberReport } from '../../src/contracts/cabinet-participants';
import { metricsWindow } from '../../src/core/chat-request-metrics';
import { createCabinetClient } from '../src/shared/api';
import { ConversationActivity } from '../src/reports/ConversationActivity';
import { ChatParticipants } from '../src/reports/participants/ChatParticipants';
import { LocalChats } from '../src/chats/LocalChats';
import { Cabinet } from '../src/app/Cabinet';
import type { CabinetQuery } from '../../src/contracts/cabinet-bot';
import MessageHistoryChart from '../src/reports/participants/MessageHistoryChart';

const chat = { chatId: 'vk:2000000001', generation: 1 } as const;
const through = Date.UTC(2026, 11, 11, 18, 30);

test('закладка расхода за пределами страницы списка сохраняет локальные права и период между двумя сводками', async () => {
  const seen: CabinetQuery[] = [];
  const client = createCabinetClient(
    new URL('http://localhost/#chat=vk%3A2000000001&generation=1&section=tokens'),
    vi.fn(),
    vi.fn(),
    async (path, init) => {
      if (String(path).endsWith('/api/access')) return Response.json({ role: 'owner' });
      const q = JSON.parse(String(init?.body)) as CabinetQuery;
      seen.push(q);
      if (q.operation === 'member_chats') return Response.json({ chats: [], next: null });
      if (q.operation === 'local_chat')
        return Response.json({ chat: { ...chat, role: 'creator', title: 'Дальняя группа' } });
      if (q.operation === 'watch')
        return Response.json({ cursor: 'first', changes: { reports: 'r', settings: 's' } });
      if (q.operation === 'local_report') {
        const group = {
          attempts: '0',
          input: '0',
          output: '0',
          unknownInput: '0',
          unknownOutput: '0',
        };
        const extra =
          q.section === 'tokens'
            ? {
                split: { startedAt: null, image: group, web: group, both: group, generator: group },
              }
            : { operations: [], operationsStartedAt: null, requestsStartedAt: null };
        return Response.json({
          section: q.section,
          report: {
            ...metricsWindow(q.period, through),
            startedAt: null,
            points: [],
            total: null,
            ...extra,
          },
        });
      }
      throw Error('Неожиданная операция ' + q.operation);
    },
  );
  const element = document.body.appendChild(document.createElement('div'));
  const root = createRoot(element);
  const button = (label: string) =>
    [...element.querySelectorAll('button')].find((b) => b.textContent === label)!;
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    expect(element.querySelector('.cabinet-identity strong')?.textContent).toBe('Дальняя группа');
    expect(element.querySelector('nav [aria-current=page]')?.textContent).toBe('Расход токенов');
    await act(async () => button('Месяц').click());
    await act(async () => button('Работа Пенька').click());
    expect(seen).toContainEqual({
      operation: 'local_report',
      ...chat,
      section: 'activity',
      period: 'month',
    });
    expect(seen.some((q) => q.operation === 'report' || q.operation === 'budget')).toBe(false);
  } finally {
    await act(async () => root.unmount());
    element.remove();
    window.history.replaceState(null, '', '/');
  }
});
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
  const start = q.section === 'activity' ? q.offset : 0;
  const ordered =
    q.section === 'activity' && q.sort === 'messages' && q.direction === 'desc'
      ? [...people].reverse()
      : people;
  const size = q.section === 'activity' ? q.limit : 0;
  return {
    ...window,
    people: 200,
    snapshotAt: through,
    rosterComplete: true,
    coverage: { movements: 'partial', messages: 'complete', requests: 'none', tokens: 'none' },
    starts: { movements: window.from, messages: window.from, requests: through, tokens: through },
    total: null,
    intervals: [],
    members: ordered.slice(start, start + size),
    totalMembers: people.length,
    next: null,
    ...(q.section === 'messages' && {
      messageTimeline: {
        total: { count: 4, coverage: 'partial' as const },
        points: window.points.map((at, i) => ({
          at,
          count: i || null,
          coverage: i ? ('partial' as const) : ('none' as const),
        })),
        weekdays: Array.from({ length: 7 }, () => ({ count: 2, coverage: 'partial' as const })),
      },
    }),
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

test('одна подсказка объясняет ограничения выбранных отчётов и исчезает при полном учёте', async () => {
  const { LiveChanges } = await import('../src/shared/live/LiveChanges');
  let phase: 'late' | 'gap' | 'complete' = 'late';
  const client = createCabinetClient(
    new URL('http://localhost'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const q = JSON.parse(String(init?.body));
      const data: MemberReport = report(q);
      data.coverage = {
        movements: 'complete',
        messages: 'complete',
        requests: 'complete',
        tokens: 'complete',
      };
      data.starts = {
        movements: data.from,
        messages: data.from,
        requests: data.from,
        tokens: data.from,
      };
      if (phase === 'late') {
        for (const k of ['messages', 'requests', 'tokens'] as const) {
          data.coverage[k] = 'partial';
          data.starts[k] = data.from + 60_000;
        }
      } else if (phase === 'gap') {
        data.coverage.messages = 'partial';
        data.coverage.requests = 'none';
        if (q.section === 'activity') {
          data.members[0] = {
            ...data.members[0]!,
            model: {
              input: '0',
              output: '0',
              unknownInput: '1',
              unknownOutput: '0',
              attempts: '1',
            },
          };
        }
      }
      if (data.messageTimeline) data.messageTimeline.total.coverage = data.coverage.messages;
      return Response.json(data);
    },
  );
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el);
  const notices = () => el.querySelectorAll('[aria-label="Ограничения статистики"]');
  const render = () =>
    act(async () =>
      root.render(
        <LiveChanges.Provider value={{ messages: phase, movements: phase, participants: phase }}>
          <ChatParticipants client={client} chat={chat} view="local" />
        </LiveChanges.Provider>,
      ),
    );
  try {
    await render();
    await act(() => vi.dynamicImportSettled());
    expect(notices()).toHaveLength(1);
    expect(notices()[0]?.textContent).toContain(
      'За начало периода нет непрерывной истории сообщений, обращений к боту и расхода токенов.',
    );
    expect(el.textContent).not.toMatch(/неполные данные/i);
    const table = el.querySelector('table');
    phase = 'gap';
    await render();
    expect(notices()).toHaveLength(1);
    expect(notices()[0]?.textContent).toContain(
      'В истории сообщений есть интервалы без наблюдений.',
    );
    expect(notices()[0]?.textContent).toContain('нет записей для подсчёта обращений к боту');
    expect(notices()[0]?.textContent).toContain('не записан расход');
    expect(el.querySelector('.member-tokens')?.textContent).toContain('Вход Нет данныхВыход 0');
    phase = 'complete';
    await render();
    expect(notices()).toHaveLength(0);
    expect(el.querySelector('table')).toBe(table);
  } finally {
    await act(async () => root.unmount());
    el.remove();
  }
});

test('смена разреза снимает выбор последней даты, живое обновление сохраняет разрез', async () => {
  const data = report({
    ...chat,
    operation: 'members',
    section: 'messages',
    view: 'local',
    period: 'year',
  });
  const timeline = data.messageTimeline!;
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el);
  const chart = () => el.querySelector<HTMLElement>('[aria-label="Число сообщений в беседе"]')!;
  const weekdays = () => [...el.querySelectorAll('dl dt')].map((n) => n.textContent);
  try {
    await act(async () => root.render(<MessageHistoryChart data={data} timeline={timeline} />));
    const calendar = chart();
    await act(async () => {
      calendar.querySelector<HTMLElement>('[tabindex="0"]')!.focus();
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      );
    });
    const toggle = [...el.querySelectorAll('button')].find(
      (n) => n.textContent === 'По дням недели',
    )!;
    await act(async () => toggle.click());
    expect(weekdays()).toEqual(['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']);
    expect(calendar.isConnected).toBe(false);
    const week = chart();
    await act(async () =>
      root.render(
        <MessageHistoryChart
          data={data}
          timeline={{ ...timeline, total: { ...timeline.total, count: 5 } }}
        />,
      ),
    );
    expect(chart()).toBe(week);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(el.querySelector('.message-history-summary p')?.textContent).toBe('5');
  } finally {
    await act(async () => root.unmount());
    el.remove();
  }
});

test('график и таблица сохраняют независимые периоды, данные и пагинацию', async () => {
  const queries: MemberQuery[] = [];
  const delayed = Promise.withResolvers<void>();
  const client = createCabinetClient(
    new URL('http://localhost'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const q = JSON.parse(String(init?.body));
      queries.push(q);
      if (q.section === 'movements' && q.period === 'month') await delayed.promise;
      return Response.json(report(q));
    },
  );
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  const rows = () => Array.from(el.querySelectorAll<HTMLTableRowElement>('tbody tr'));
  const button = (s: string) =>
    el.querySelector<HTMLButtonElement>('button[aria-label="' + s + '"]')!;
  const period = (block: string, title: string) =>
    Array.from(el.querySelectorAll<HTMLButtonElement>('[aria-label="' + block + '"] button')).find(
      (b) => b.textContent === title,
    )!;
  try {
    await act(async () =>
      root.render(
        <>
          <ConversationActivity client={client} chat={chat} view="local" denied={vi.fn()} />
          <ChatParticipants client={client} chat={chat} view="local" />
        </>,
      ),
    );
    await act(() => vi.dynamicImportSettled());
    expect(queries).toHaveLength(3);
    expect(el.querySelector('.member-report-block h3')?.textContent).toBe('Сообщения беседы');
    expect(rows()).toHaveLength(10);
    expect(rows()[0]!.textContent).toContain('Участник 62');
    expect(el.querySelector('th[aria-sort="descending"]')?.textContent).toContain(
      'Сообщениясегодня',
    );
    await act(async () => button('Следующая страница').click());
    expect(rows()[0]!.textContent).toContain('Участник 52');
    await act(async () => button('Подробности об участнике Участник 52').click());
    const table = el.querySelector('table');
    await act(async () => period('Период сообщений', 'Год').click());
    await act(async () => period('Разрез сообщений', 'По дням недели').click());
    expect(el.querySelector('table')).toBe(table);
    expect(el.querySelector('.member-expanded')).not.toBeNull();
    expect(queries.filter((q) => 'section' in q && q.section === 'movements')).toHaveLength(1);
    await act(async () => period('Период движения', 'Месяц').click());
    expect(el.querySelector('table')).toBe(table);
    expect(el.querySelector('.member-expanded')).not.toBeNull();
    expect(el.textContent).toContain('11–20 из 62');
    await act(async () => delayed.resolve());
    expect(el.querySelector('.movement-axis')?.textContent).toContain('Дни');
    expect(queries.filter((q) => 'section' in q && q.section === 'activity')).toHaveLength(2);
    const chart = el.querySelector('figure');
    await act(async () => period('Период таблицы', 'Год').click());
    expect(el.querySelector('figure')).toBe(chart);
    expect(el.querySelector('th[aria-sort="descending"]')?.textContent).toContain('за этот год');
    expect(el.querySelector('.member-period-note strong')?.textContent).toContain('18:30');
    expect(el.textContent).toContain('1–10 из 62');
    await act(async () =>
      el.querySelector<HTMLElement>('th[aria-sort="descending"] [role=button]')!.click(),
    );
    expect(rows()[0]!.textContent).toContain('Участник 1');
    expect(rows()[0]!.cells[1]!.textContent).toBe('0');
    expect(rows()[0]!.cells[2]!.textContent).toBe('Нет данных');
    const size = el.querySelector<HTMLSelectElement>('select[aria-label="Строк на странице"]')!;
    await act(async () => {
      size.value = '50';
      size.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => button('Следующая страница').click());
    expect(rows()).toHaveLength(12);
    expect(el.textContent).toContain('51–62 из 62');
    expect(button('Следующая страница').disabled).toBe(true);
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
      'Вступили 0 · Ушли 2 · Учтена часть интервала',
    );
  } finally {
    await act(async () => root.unmount());
    el.remove();
  }
}, 15_000);

test('быстрая смена сортировки оставляет заголовки на месте и показывает последний выбранный порядок', async () => {
  const waits: {
    field: string;
    direction: string;
    asOf: number | undefined;
    signal: AbortSignal | null | undefined;
    done: (status: number) => void;
  }[] = [];
  const sections: string[] = [];
  const members = [
    { ...people[0]!, messages: 9, requests: 1 },
    { ...people[1]!, messages: 2, requests: 8 },
    { ...people[2]!, messages: 5, requests: 4 },
  ];
  let delay = false;
  const client = createCabinetClient(
    new URL('http://localhost'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const q = JSON.parse(String(init?.body)) as Extract<MemberQuery, { operation: 'members' }>;
      const data = report(q);
      sections.push(q.section!);
      if (q.section === 'activity') {
        if (delay) {
          const wait = Promise.withResolvers<number>();
          waits.push({
            field: q.sort,
            direction: q.direction,
            asOf: q.asOf,
            signal: init?.signal,
            done: wait.resolve,
          });
          const status = await wait.promise;
          if (status === 403) return Response.json({ error: 'forbidden' }, { status });
          if (status !== 200) return Response.json({ error: 'unavailable' }, { status });
        }
        const field = q.sort === 'requests' ? 'requests' : 'messages';
        data.members = [...members].sort(
          (a, b) => (a[field] - b[field]) * (q.direction === 'asc' ? 1 : -1),
        );
        data.totalMembers = members.length;
      }
      return Response.json(data);
    },
  );
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(<ChatParticipants client={client} chat={chat} view="local" />),
    );
    await act(() => vi.dynamicImportSettled());
    const table = el.querySelector('table')!;
    const header = table.tHead!;
    const rows = table.tBodies[0]!;
    const section = table.closest('section')!;
    const notes = section.querySelector('.member-period-note');
    const pager = section.querySelector('nav');
    const warning = el.querySelector('.coverage-notice');
    const disclosure = section.querySelector<HTMLButtonElement>('.MuiAccordionSummary-root')!;
    await act(async () => disclosure.click());
    const messages = header.querySelector<HTMLElement>('[aria-label="Сообщения сегодня"]')!;
    const requests = header.querySelector<HTMLElement>('[aria-label="Обращения к боту сегодня"]')!;
    expect(rows.rows[0]!.textContent).toContain('Участник 1');
    delay = true;
    for (const control of [messages, requests, requests, messages, requests]) {
      await act(async () => control.focus());
      await act(async () => control.click());
      expect(el.querySelector('thead')).toBe(header);
      expect(document.activeElement).toBe(control);
      expect(rows.getAttribute('aria-busy')).toBe('true');
      expect(rows.querySelectorAll('.MuiSkeleton-root').length).toBeGreaterThan(0);
      expect(rows.textContent).not.toContain('Участник');
      expect(section.getAttribute('aria-busy')).not.toBe('true');
      expect(section.querySelector('.member-period-note')).toBe(notes);
      expect(section.querySelector('nav')).toBe(pager);
      expect(disclosure.getAttribute('aria-expanded')).toBe('true');
      expect(el.querySelector('.coverage-notice')).toBe(warning);
    }
    expect(waits.map(({ field, direction }) => [field, direction])).toEqual([
      ['messages', 'asc'],
      ['requests', 'desc'],
      ['requests', 'asc'],
      ['messages', 'desc'],
      ['requests', 'desc'],
    ]);
    expect(waits.slice(0, -1).every((w) => w.signal?.aborted)).toBe(true);
    expect(waits.every((w) => w.asOf === through)).toBe(true);
    await act(async () => waits.at(-1)!.done(200));
    await act(async () =>
      waits
        .slice(0, -1)
        .reverse()
        .forEach((w) => w.done(200)),
    );
    expect(rows.querySelector('.MuiSkeleton-root')).toBeNull();
    expect(header.querySelector('[aria-sort="descending"]')).toBe(requests.closest('th'));
    expect([...rows.rows].map((row) => row.cells[2]!.textContent)).toEqual(['8', '4', '1']);
    await act(async () => requests.click());
    await act(async () => waits.at(-1)!.done(503));
    expect(rows.textContent).toContain('временно недоступны');
    expect(el.querySelector('thead')).toBe(header);
    await act(async () => messages.click());
    await act(async () => waits.at(-1)!.done(200));
    expect([...rows.rows].map((row) => row.cells[1]!.textContent)).toEqual(['9', '5', '2']);
    expect(sections).not.toContain('messages');
    expect(sections).not.toContain('movements');
    const year = [
      ...section.querySelectorAll<HTMLButtonElement>('[aria-label="Период таблицы"] button'),
    ].find((button) => button.textContent === 'Год')!;
    await act(async () => year.click());
    expect(waits.at(-1)!.asOf).toBeUndefined();
    expect(section.querySelector('.member-period-note')).toBe(notes);
    expect(section.textContent).toContain('Обновляем данные');
    await act(async () => waits.at(-1)!.done(200));
    await act(async () => requests.click());
    await act(async () => waits.at(-1)!.done(403));
    expect(el.textContent).toContain('Доступ к этим данным закрыт.');
    expect(el.querySelector('table')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    el.remove();
  }
}, 15_000);

test.each([
  ['creator', 'Создатель беседы'],
  ['admin', 'Администратор Пенька'],
] as const)(
  'местная роль %s видна в списке и отчёте, возврат восстанавливает фокус',
  async (role, label) => {
    const seen: MemberQuery[] = [];
    const client = createCabinetClient(
      new URL('http://localhost'),
      vi.fn(),
      vi.fn(),
      async (_, init) => {
        const q: import('../../src/contracts/cabinet-bot').CabinetQuery = JSON.parse(
          String(init?.body),
        );
        if (q.operation === 'watch')
          return Response.json({
            cursor: 'first',
            changes: {
              list: 'list',
              settings: 'set',
              messages: 'm',
              movements: 'r',
              participants: 'p',
            },
          });
        if (q.operation === 'local_report')
          return Response.json({
            section: 'activity',
            report: {
              ...metricsWindow('today', through),
              points: [],
              total: null,
              startedAt: null,
              requestsStartedAt: null,
              operationsStartedAt: null,
              operations: [],
            },
          });
        if (q.operation !== 'member_chats' && q.operation !== 'members')
          throw new Error('Лишняя операция');
        seen.push(q);
        return Response.json(
          q.operation === 'member_chats'
            ? { chats: [{ ...chat, title: 'Весна', role }], next: null }
            : report(q),
        );
      },
    );
    const element = document.body.appendChild(document.createElement('div'));
    const root = createRoot(element);
    const entry = () => element.querySelector<HTMLButtonElement>('button[aria-label="Весна"]')!;
    try {
      await act(async () => root.render(<LocalChats client={client} />));
      expect(entry().textContent).toContain(label);
      await act(async () => entry().click());
      await act(() => vi.dynamicImportSettled());
      expect(element.querySelector('.cabinet-identity')?.textContent).toContain(label);
      expect(document.activeElement?.textContent).toBe('Обзор');
      await act(async () =>
        element.querySelector<HTMLButtonElement>('#cabinet-section-members')!.click(),
      );
      expect(document.activeElement?.textContent).toBe('Участники');
      expect(
        seen
          .filter((q) => q.operation === 'members')
          .map((q) => q.section + '/' + q.view)
          .sort(),
      ).toEqual(['activity/local', 'activity/local', 'messages/local']);
      const jump = [...element.querySelectorAll('button')].find(
        (b) => b.textContent === 'Динамика беседы',
      )!;
      await act(async () => jump.click());
      expect(document.activeElement?.textContent).toBe('Сообщения и состав');
      expect(seen).toContainEqual(
        expect.objectContaining({ operation: 'members', section: 'messages', view: 'local' }),
      );
      expect(seen).toContainEqual(
        expect.objectContaining({ operation: 'members', section: 'movements', view: 'local' }),
      );
      const back = [...element.querySelectorAll('button')].find(
        (b) => b.textContent === 'Мои беседы',
      )!;
      await act(async () => back.click());
      expect(document.activeElement).toBe(entry());
    } finally {
      await act(async () => root.unmount());
      element.remove();
    }
  },
);

test('новое сообщение обновляет видимые числа и сохраняет страницу, раскрытие и график состава', async () => {
  const { LiveChanges } = await import('../src/shared/live/LiveChanges');
  const log: Extract<MemberQuery, { operation: 'members' }>[] = [];
  let count = 0;
  const waiting = Promise.withResolvers<void>();
  const client = createCabinetClient(
    new URL('http://localhost'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const q = JSON.parse(String(init?.body)) as Extract<MemberQuery, { operation: 'members' }>;
      log.push(q);
      if (count && q.section === 'activity') await waiting.promise;
      const data = report(q);
      if (data.messageTimeline) data.messageTimeline.total.count = 4 + count;
      data.members = data.members.map((row) => ({ ...row, requests: count }));
      return Response.json(data);
    },
  );
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  const render = (n: string) =>
    root.render(
      <LiveChanges.Provider value={{ messages: n, participants: n, movements: 'r' }}>
        <ChatParticipants client={client} chat={chat} view="local" />
      </LiveChanges.Provider>,
    );
  try {
    await act(async () => render('a'));
    await act(() => vi.dynamicImportSettled());
    await act(async () =>
      el.querySelector<HTMLButtonElement>('[aria-label="Следующая страница"]')!.click(),
    );
    await act(async () =>
      el
        .querySelector<HTMLButtonElement>('[aria-label="Подробности об участнике Участник 52"]')!
        .click(),
    );
    const table = el.querySelector('table');
    count = 1;
    await act(async () => render('b'));
    expect(el.querySelector('table')).toBe(table);
    expect(el.textContent).toContain('11–20 из 62');
    expect(log.at(-1)).toMatchObject({ section: 'activity', period: 'today', offset: 10 });
    expect(log.at(-1)).not.toHaveProperty('asOf');
    count = 2;
    await act(async () => render('c'));
    await act(async () => render('d'));
    expect(log.filter((q) => q.section === 'activity')).toHaveLength(3);
    await act(async () => waiting.resolve());
    expect(log.filter((q) => q.section === 'activity')).toHaveLength(4);
    expect(log.filter((q) => q.section === 'movements')).toHaveLength(0);
    expect(el.querySelector('table')).toBe(table);
    expect(el.querySelector('.member-expanded')).not.toBeNull();
    expect(el.querySelector('[aria-label="Вступления и уходы"]')).toBeNull();
    expect(el.querySelector('tbody tr')?.children[2]?.textContent).toBe('2');
  } finally {
    await act(async () => root.unmount());
    el.remove();
  }
});

test.each([
  ['tokens', false, 51],
  ['tokens', true, 51],
  ['activity', false, 51],
  ['members', true, 1],
] as const)(
  'закладка %s при отказе watch, Mini Apps %s, группа %i',
  async (section, mini, index) => {
    const rows = Array.from({ length: 51 }, (_, i) => ({
      chatId: 'vk:' + (2000000001 + i),
      generation: 1,
      role: mini ? 'creator' : 'admin',
      title: 'Беседа ' + (i + 1),
    }));
    const target = rows[index - 1]!;
    const seen: CabinetQuery[] = [];
    let live = false;
    const address = mini ? 'http://localhost/mini?sign=fake' : 'http://localhost/';
    const client = createCabinetClient(
      new URL(address + '#chat=' + target.chatId + '&generation=1&section=' + section),
      vi.fn(),
      vi.fn(),
      async (path, init) => {
        if (path === '/api/access') return Response.json({ role: mini ? 'owner' : 'local' });
        if (path === '/api/auth/mini') return Response.json({ token: 'ticket' });
        const q: CabinetQuery = JSON.parse(String(init?.body));
        seen.push(q);
        if (q.operation === 'watch')
          return live
            ? Response.json({
                topic: q.topic,
                cursor: 'c'.repeat(43),
                changes: { reports: 'r'.repeat(43), settings: 's'.repeat(43) },
              })
            : Response.json({ error: 'unavailable' }, { status: 503 });
        if (q.operation === 'member_chats')
          return Response.json({ chats: rows.slice(0, 50), next: rows[49]!.chatId });
        if (q.operation === 'local_chat') return Response.json({ chat: target });
        if (q.operation === 'members') return Response.json(report(q));
        if (q.operation === 'local_report') {
          const amount = {
            attempts: '0',
            input: '0',
            output: '0',
            unknownInput: '0',
            unknownOutput: '0',
          };
          return Response.json({
            section: q.section,
            report: {
              ...metricsWindow(q.period, through),
              startedAt: null,
              total: null,
              points: [],
              ...(q.section === 'activity'
                ? { operationsStartedAt: null, requestsStartedAt: null, operations: [] }
                : {
                    split: {
                      image: amount,
                      web: amount,
                      both: amount,
                      generator: amount,
                      startedAt: null,
                    },
                  }),
            },
          });
        }
        throw Error('Лишняя операция');
      },
    );
    const el = document.body.appendChild(document.createElement('div')),
      root = createRoot(el);
    try {
      await act(async () => root.render(<Cabinet client={client} />));
      expect(el.querySelector('.cabinet-identity strong')?.textContent).toBe(target.title);
      expect(seen.filter((q) => q.operation === 'local_chat')).toHaveLength(index === 1 ? 0 : 1);
      expect(seen.filter((q) => q.operation === 'member_chats')).toEqual([
        { operation: 'member_chats' },
      ]);
      if (section !== 'members') {
        expect(seen).toContainEqual({
          operation: 'local_report',
          chatId: target.chatId,
          generation: 1,
          period: 'today',
          section,
        });
        expect(el.textContent).not.toContain('Произошла ошибка');
        live = true;
        await act(async () => {
          window.dispatchEvent(new Event('online'));
        });
        expect(seen.filter((q) => q.operation === 'local_report')).toHaveLength(2);
      } else expect(seen.some((q) => q.operation === 'members')).toBe(true);
      await act(async () =>
        [...el.querySelectorAll('button')].find((b) => b.textContent === 'Мои беседы')!.click(),
      );
      expect(el.querySelector('h1')?.textContent).toBe('Мои беседы');
    } finally {
      await act(async () => root.unmount());
      el.remove();
      window.history.replaceState(null, '', '/');
    }
  },
);

test('недоступны список и карточка, повтор проверяет права и возвращает к разрешённому списку', async () => {
  let denied = false;
  const calls: string[] = [];
  const client = createCabinetClient(
    new URL('http://localhost/#chat=vk:2000000001&generation=1&section=tokens'),
    vi.fn(),
    vi.fn(),
    async (path, init) => {
      if (path === '/api/access') return Response.json({ role: 'local' });
      const q: CabinetQuery = JSON.parse(String(init?.body));
      calls.push(q.operation);
      if (denied && q.operation === 'local_chat')
        return Response.json({ error: 'forbidden' }, { status: 403 });
      if (denied && q.operation === 'member_chats') return Response.json({ chats: [], next: null });
      return Response.json({ error: 'unavailable' }, { status: 503 });
    },
  );
  const el = document.body.appendChild(document.createElement('div')),
    root = createRoot(el);
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    expect(el.textContent).toContain('Не удалось загрузить карточку беседы');
    denied = true;
    await act(async () =>
      [...el.querySelectorAll('button')].find((b) => b.textContent === 'Повторить')!.click(),
    );
    expect(el.textContent).toContain('Доступ к этой беседе закрыт');
    expect(calls).not.toContain('local_report');
  } finally {
    await act(async () => root.unmount());
    el.remove();
    window.history.replaceState(null, '', '/');
  }
});
