// @vitest-environment jsdom
import { LiveChanges } from '../src/shared/live/LiveChanges';
import { overviewReply } from './overview-fixture';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createCabinetClient } from '../src/shared/api';
import { SplitTokens } from '../src/reports/tokens/SplitTokens';
import { ChatReports } from '../src/reports/ChatReports';
import { Cabinet } from '../src/app/Cabinet';
import type { CabinetQuery } from '../../src/contracts/cabinet-bot';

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
const amounts = { attempts: '0', input: '0', output: '0', unknownInput: '0', unknownOutput: '0' };
const split = { image: amounts, web: amounts, both: amounts, generator: amounts, startedAt: 0 };
const total = {
  tokens: amounts,
  main: { tokens: amounts },
  subagents: { tokens: amounts },
  background: amounts,
  initiative: amounts,
  initiativeDelivered: '0',
};
const target = { chatId: 'vk:2000000001', generation: 1 } as const;
test.each(['local', 'owner'] as const)(
  'неполный отчёт, повтор за выбранный период и возврат, %s',
  async (role) => {
    const host = document.body.appendChild(document.createElement('div')),
      root = createRoot(host);
    const requests: CabinetQuery[] = [];
    const address = role === 'local' ? 'http://localhost/' : 'http://localhost/mini?sign=secret';
    const client = createCabinetClient(
      new URL(address + '#chat=vk%3A2000000001&generation=1&section=tokens'),
      vi.fn(),
      vi.fn(),
      async (path, init) => {
        if (path === '/api/auth/mini') return Response.json({ token: 'secret' });
        if (path === '/api/access') return Response.json({ role });
        const q: CabinetQuery = JSON.parse(String(init?.body));
        if (q.operation === 'watch')
          return Response.json({ cursor: '1', changes: { settings: 'a', reports: '1' } });
        if (q.operation === 'member_chats')
          return Response.json({
            chats: [{ ...target, title: 'Беседа', role: role === 'local' ? 'admin' : 'creator' }],
            next: null,
          });
        if (q.operation !== 'local_report') throw Error('Лишний запрос');
        requests.push(q);
        if (requests.length === 1) return Response.json({ error: 'unavailable' }, { status: 503 });
        const report = {
          period: q.period,
          granularity: q.period === 'today' ? 'hour' : 'day',
          from: 0,
          through: 1,
          points: [],
          startedAt: 0,
          total,
        };
        return Response.json({
          section: 'tokens',
          report: requests.length === 3 ? { ...report, split } : { ...report, hidden: 'secret' },
        });
      },
    );
    const click = (text: string) =>
      act(async () =>
        [...host.querySelectorAll('button')].find((b) => b.textContent === text)!.click(),
      );
    // Проверяем ручные действия до очередного фонового запроса.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => root.render(<Cabinet client={client} />));
      expect(host.textContent).toContain('Произошла ошибка');
      await click('Месяц');
      expect(host.textContent).toContain('Не удалось загрузить отчёт о расходе токенов');
      expect(host.textContent).not.toMatch(/secret|Внешний генератор/);
      await click('Повторить');
      expect(requests[2]).toEqual({
        ...target,
        operation: 'local_report',
        section: 'tokens',
        period: 'month',
      });
      expect(host.textContent).toContain('Внешний генератор');
      await click('Неделя');
      expect(host.textContent).toContain('Произошла ошибка');
      await click('Мои беседы');
      expect(host.textContent).toContain('Мои беседы');
    } finally {
      vi.useRealTimers();
      await act(async () => root.unmount());
      host.remove();
    }
  },
);

test('попытки генератора при одинаковом, нулевом и неизвестном расходе', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  const render = (generator: typeof amounts, startedAt: number | null = 0) =>
    act(async () =>
      root.render(
        <SplitTokens
          data={{
            period: 'today',
            granularity: 'hour',
            from: 0,
            through: 10,
            split: { ...split, startedAt, generator },
            startedAt: 0,
            total,
            points: [],
          }}
        />,
      ),
    );
  const cells = () =>
    [...host.querySelectorAll('[aria-label="Попытки внешнего генератора"] td')].map(
      (cell) => cell.textContent,
    );
  try {
    for (const attempts of ['0', '1', '2']) {
      await render({ ...amounts, attempts });
      expect(cells()).toEqual([attempts, '0', '0']);
    }
    for (const attempts of ['1', '2', '2']) {
      await render({ ...amounts, input: '8', output: '4', attempts });
      expect(cells()).toEqual([attempts, '8', '4']);
    }
    await render({ ...amounts, attempts: '1', unknownInput: '1', unknownOutput: '1' });
    expect(cells()).toEqual(['1', 'Нет данных', 'Нет данных']);
    await render({ ...amounts, attempts: '2', input: '8', output: '4', unknownOutput: '1' }, 1);
    expect(cells()).toEqual(['2', '8', '4Без замера · 1']);
    expect(host.textContent).toContain('Данные с');
    await render(amounts, null);
    expect(cells()).toEqual([]);
    expect(host.textContent).toContain('Нет данных за период');
  } finally {
    await act(async () => root.unmount());
  }
});

test('смена периода сохраняет таблицу, поздний ответ и отзыв прав не возвращают прежние цифры', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const month = Promise.withResolvers<Response>();
  const week = Promise.withResolvers<Response>();
  const denied = vi.fn();
  const response = (period: string, input: string) =>
    Response.json({
      section: 'tokens',
      report: {
        period,
        granularity: period === 'today' ? 'hour' : 'day',
        from: 0,
        through: 1,
        points: [],
        startedAt: 0,
        split,
        total: { ...total, tokens: { ...amounts, input } },
      },
    });
  const client = createCabinetClient(
    new URL('http://localhost/'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const query = JSON.parse(String(init?.body));
      if (query.period === 'month') return month.promise;
      if (query.period === 'week') return week.promise;
      if (query.period === 'year') return Response.json({ error: 'forbidden' }, { status: 403 });
      return response('today', '138');
    },
  );
  const show = (period: 'today' | 'month' | 'week' | 'year') =>
    act(async () => {
      root.render(
        <ChatReports
          chat={target}
          client={client}
          view="local"
          kind="tokens"
          period={period}
          setPeriod={vi.fn()}
          onDenied={denied}
        />,
      );
    });
  try {
    await show('today');
    const table = host.querySelector('table')!;
    const chart = host.querySelector('figure')!;
    expect(table.textContent).toContain('138');
    await show('month');
    expect(table.isConnected).toBe(true);
    expect(chart.isConnected).toBe(true);
    expect(table.closest('[inert][aria-hidden=true]')).not.toBeNull();
    expect(host.querySelector('[aria-busy=true]')?.textContent).toContain('Загружаем отчёт');
    await show('week');
    await act(async () => week.resolve(response('week', '729')));
    expect(host.querySelector('table')).toBe(table);
    expect(host.querySelector('figure')).toBe(chart);
    expect(table.closest('[inert]')).toBeNull();
    expect(table.textContent).toContain('729');
    await act(async () => month.resolve(response('month', '426')));
    expect(table.textContent).not.toContain('426');
    await show('year');
    expect(denied).toHaveBeenCalledOnce();
    expect(table.isConnected).toBe(false);
    expect(host.textContent).not.toContain('729');
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

test.each(['owner', 'local'] as const)(
  'повтор отчёта, задержка ответа и новая отметка данных · %s',
  async (view) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const response = (period: 'today' | 'week' | 'month') => {
      const result = overviewReply({
        operation: 'local_report',
        ...target,
        section: 'activity',
        period,
      });
      if (!('report' in result) || !result.report.total) throw Error('Ожидался отчёт');
      if (view === 'local') return Response.json(result);
      const token = { ...amounts, input: '210' };
      Object.assign(result.report.total, {
        tokens: token,
        background: token,
        initiative: token,
        initiativeDelivered: '1',
      });
      Object.assign(result.report.total.main, { tokens: token });
      Object.assign(result.report.total.subagents, { tokens: token });
      for (const point of result.report.points)
        Object.assign(point, { tokens: '42', incomplete: false });
      return Response.json({ ...result.report, split });
    };
    const week = Promise.withResolvers<Response>();
    const fail = () => new Response(null, { status: 503 });
    let count = 0;
    const client = createCabinetClient(
      new URL(location.href),
      vi.fn(),
      vi.fn(),
      async (_, init) => {
        const q = JSON.parse(String(init?.body));
        if (q.period !== 'week') return response(q.period);
        count++;
        if (count === 1) return fail();
        return count === 2 ? week.promise : response('week');
      },
    );
    const show = (period: 'today' | 'week' | 'month', stamp = '1') =>
      act(async () => {
        root.render(
          <LiveChanges.Provider value={{ reports: stamp }}>
            <ChatReports
              chat={target}
              client={client}
              view={view}
              kind="activity"
              period={period}
              setPeriod={vi.fn()}
            />
          </LiveChanges.Provider>,
        );
      });
    const button = (label: string) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;
    try {
      await show('today');
      const select = host.querySelector('select')!;
      act(() => {
        select.value = 'quota';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const kept = ['.periods', 'figure', 'table', '.summary-grid', 'select'].map((s) =>
        host.querySelector(s),
      );
      const busy = () => host.querySelector('.report-body')?.getAttribute('aria-busy');
      await show('week');
      const retry = button('Повторить');
      await act(async () => {
        retry.focus();
        retry.click();
      });
      expect(busy()).toBe('true');
      expect(host.textContent).toContain('Загружаем отчёт за неделю…');
      expect(host.textContent).not.toContain('Произошла ошибка');
      expect(host.querySelector('.report-values')?.hasAttribute('inert')).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(1600));
      await act(async () => retry.click());
      expect(count).toBe(2);
      if (view === 'owner') {
        await show('week', '2');
        await show('week', '3');
        await act(async () => button('Месяц').focus());
      }
      await act(async () => week.resolve(response('week')));
      expect(count).toBe(view === 'owner' ? 3 : 2);
      expect(busy()).toBe('false');
      expect(document.activeElement).toBe(button(view === 'owner' ? 'Месяц' : 'Неделя'));
      expect(select.value).toBe('quota');
      expect(kept.map((el) => el?.isConnected)).toEqual([true, true, true, true, true]);
      expect(host.querySelector('.report-values')?.hasAttribute('inert')).toBe(false);
    } finally {
      act(() => root.unmount());
      host.remove();
      vi.useRealTimers();
    }
  },
);

test('повтор во время автоматического чтения не добавляет запрос, после второго сбоя можно сменить период', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const automatic = Promise.withResolvers<Response>(),
    manual = Promise.withResolvers<Response>();
  const failure = () => new Response(null, { status: 503 });
  let weeks = 0;
  const client = createCabinetClient(new URL(location.href), vi.fn(), vi.fn(), async (_, init) => {
    const query: CabinetQuery = JSON.parse(String(init?.body));
    if (query.operation === 'local_report' && query.period === 'week') {
      weeks++;
      if (weeks === 1) return failure();
      return weeks === 2 ? automatic.promise : manual.promise;
    }
    return Response.json(overviewReply(query));
  });
  const show = (period: 'week' | 'month') =>
    act(async () =>
      root.render(
        <ChatReports
          chat={target}
          client={client}
          view="local"
          kind="activity"
          period={period}
          setPeriod={vi.fn()}
        />,
      ),
    );
  const retry = () =>
    act(async () => host.querySelector<HTMLButtonElement>('.cabinet-error button')!.click());
  try {
    await show('week');
    await act(() => vi.advanceTimersByTimeAsync(1100));
    expect(weeks).toBe(2);
    await retry();
    expect(host.textContent).toContain('Загружаем отчёт за неделю');
    await act(async () => automatic.resolve(failure()));
    expect(weeks).toBe(2);
    expect(host.textContent).toContain('Повторить');
    await retry();
    expect(weeks).toBe(3);
    await show('month');
    const table = host.querySelector('table')!;
    expect(table).not.toBeNull();
    await act(async () => manual.resolve(failure()));
    expect(table.isConnected).toBe(true);
    expect(host.querySelector('.periods [aria-pressed=true]')?.textContent).toBe('Месяц');
    expect(host.textContent).not.toContain('Произошла ошибка');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
  }
});
