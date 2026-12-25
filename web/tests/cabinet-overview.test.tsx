// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { CabinetQuery } from '../../src/contracts/cabinet-bot';
import { Cabinet } from '../src/app/Cabinet';
import { createCabinetClient } from '../src/shared/api';
import { group, overviewReply } from './overview-fixture';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

async function mount(intercept?: (query: CabinetQuery) => Promise<Response> | undefined) {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const seen: CabinetQuery[] = [];
  const client = createCabinetClient(
    new URL(location.href),
    vi.fn(),
    vi.fn(),
    async (path, init) => {
      if (path === '/api/access') return Response.json({ role: 'local' });
      const q: CabinetQuery = JSON.parse(String(init?.body));
      seen.push(q);
      return intercept?.(q) ?? Response.json(overviewReply(q));
    },
  );
  const click = (label: string) =>
    act(async () => {
      const target = [...host.querySelectorAll('button')].find(
        (b) =>
          b.textContent === label ||
          b.ariaLabel === label ||
          (b.matches('.overview-metric') && b.firstElementChild?.textContent === label),
      );
      if (!target) throw Error('Нет кнопки ' + label);
      target.click();
    });
  await act(async () => root.render(<Cabinet client={client} />));
  await click(group.title);
  const numbers = () =>
    [...host.querySelectorAll('.overview-metric strong')].map((n) => n.textContent);
  return {
    host,
    seen,
    numbers,
    click,
    close() {
      act(() => root.unmount());
      host.remove();
    },
  };
}

test('день, неделя, месяц, год — две сводки и одно чтение текущего состава, переход к отказам', async () => {
  const f = await mount();
  try {
    expect(f.host.querySelector('h1')?.textContent).toBe('Обзор');
    expect(f.numbers()).toEqual(['312', '24', '23', '1', '120', '74', '45', '1']);
    expect(f.host.querySelector('.overview-dates')?.textContent).toContain('UTC');
    for (const label of ['Неделя', 'Месяц', 'Год']) await f.click(label);
    expect(
      f.seen.filter((q) => q.operation === 'members' && q.section === 'activity'),
    ).toHaveLength(1);
    expect(f.seen.filter((q) => q.operation === 'local_report').map((q) => q.period)).toEqual([
      'today',
      'week',
      'month',
      'year',
    ]);
    expect(
      f.seen.some((q) => ['member_card', 'member_image', 'report'].includes(q.operation)),
    ).toBe(false);
    await f.click('Отказ по квоте');
    expect(f.host.querySelector('h1')?.textContent).toBe('Работа Пенька');
    expect(f.host.querySelector('select')?.value).toBe('quota');
    expect(f.host.querySelector('.periods [aria-pressed=true]')?.textContent).toBe('Год');
    await f.click('Обзор');
    await f.click('Доставлено');
    expect(f.host.querySelector('.delivery-total')?.textContent).toContain('23');
    await f.click('Обзор');
    await f.click('Расход токенов');
    expect(f.seen).toContainEqual(
      expect.objectContaining({ operation: 'local_report', section: 'tokens', period: 'year' }),
    );
  } finally {
    f.close();
  }
});

test('при сбое или задержке одного источника остальные доступны, поздние данные не меняют выбор', async () => {
  const delayed = Promise.withResolvers<Response>();
  let fail = true;
  let late: CabinetQuery | undefined;
  const f = await mount((q) => {
    if (q.operation === 'members' && q.section === 'messages') {
      if (fail) return Promise.resolve(new Response(null, { status: 503 }));
      if (q.period === 'week') {
        late = q;
        return delayed.promise;
      }
    }
    if (q.operation === 'local_report' && q.section === 'activity') {
      const result = overviewReply(q);
      if ('report' in result && result.report.total) result.report.total.delivered = '20';
      return Promise.resolve(Response.json(result));
    }
  });
  try {
    expect(f.numbers()).toEqual(['Нет данных', '24', '20', '1', '120', '74', '45', '1']);
    fail = false;
    await f.click('Повторить');
    expect(f.numbers()[0]).toBe('312');
    const roster = f.host.querySelector('.overview-roster');
    await f.click('Неделя');
    expect(f.host.querySelector('[aria-busy=true]')).not.toBeNull();
    expect(f.numbers().slice(1)).toEqual(['24', '20', '1', '120', '74', '45', '1']);
    await f.click('Месяц');
    expect(f.host.querySelector('.overview-roster')).toBe(roster);
    await act(async () => delayed.resolve(Response.json(overviewReply(late!))));
    expect(f.host.querySelector('.overview-dates')?.textContent).not.toContain('21 декабря');
    expect(f.host.querySelector('.periods [aria-pressed=true]')?.textContent).toBe('Месяц');
    await f.click('Без анкеты');
    await act(() => vi.dynamicImportSettled());
    expect(f.seen).toContainEqual(
      expect.objectContaining({
        section: 'activity',
        offset: 0,
        directory: { search: '', form: 'empty' },
      }),
    );
    expect(f.host.textContent).toContain('1–10 из 45');
  } finally {
    f.close();
  }
});

test('отзыв прав при смене периода закрывает и ранее загруженный состав', async () => {
  const f = await mount((q) =>
    q.operation === 'local_report' && q.period === 'year'
      ? Promise.resolve(new Response(null, { status: 403 }))
      : undefined,
  );
  try {
    await f.click('Год');
    expect(f.host.querySelector('.overview-roster')).toBeNull();
    expect(f.host.textContent).toContain('Доступ к этой беседе закрыт');
  } finally {
    f.close();
  }
});

test('обзор обновляет обращения и отказы, затем только доставку без чтения соседних блоков', async () => {
  let version = 0,
    fail = false;
  const f = await mount((q) => {
    const reply = overviewReply(q);
    if (q.operation === 'watch' && q.topic === 'overview_reports' && 'changes' in reply) {
      reply.cursor = String(version).repeat(43);
      reply.changes.reports = reply.cursor;
      if (version) reply.changes.messages = 'b'.repeat(43);
    }
    if (q.operation === 'members' && 'messageTimeline' in reply && reply.messageTimeline && version)
      reply.messageTimeline.total.count = 313;
    if (q.operation === 'local_report' && 'report' in reply && reply.report.total && version) {
      if (fail) return Promise.resolve(Response.json({ error: 'unavailable' }, { status: 503 }));
      Object.assign(reply.report.total, {
        requests: '25',
        quota: '2',
        delivered: version === 1 ? '23' : '24',
      });
    }
    return Promise.resolve(Response.json(reply));
  });
  try {
    expect(f.numbers().slice(0, 4)).toEqual(['312', '24', '23', '1']);
    version++;
    await act(() => vi.advanceTimersByTimeAsync(110));
    expect(f.numbers().slice(0, 4)).toEqual(['313', '25', '23', '2']);
    const start = f.seen.length;
    version++;
    fail = true;
    await act(() => vi.advanceTimersByTimeAsync(110));
    expect(f.host.textContent).toContain('Показаны прежние данные');
    expect(f.numbers()[2]).toBe('23');
    fail = false;
    await f.click('Повторить');
    expect(f.numbers()[2]).toBe('24');
    expect(f.host.textContent).not.toContain('Показаны прежние данные');
    expect(
      f.seen
        .slice(start)
        .filter((q) => q.operation !== 'watch')
        .map((q) => q.operation),
    ).toEqual(['local_report', 'local_report']);
  } finally {
    f.close();
  }
});

test('старый сервер оставляет доступным обновление сводки вручную', async () => {
  const f = await mount((q) =>
    q.operation === 'watch' && q.topic === 'overview_reports'
      ? Promise.resolve(Response.json({ error: 'invalid_request' }, { status: 400 }))
      : undefined,
  );
  try {
    expect(f.host.textContent).toContain('Обновите показатели вручную');
    expect(f.numbers()[0]).toBe('312');
    await f.click('Обновить показатели');
    expect(f.seen.filter((q) => q.operation === 'local_report')).toHaveLength(2);
  } finally {
    f.close();
  }
});

test('повтор блока работы Пенька дожидается ответа, не затрагивая соседние данные', async () => {
  const delayed = Promise.withResolvers<Response>();
  let reads = 0;
  const f = await mount((q) => {
    if (q.operation === 'local_report') {
      reads++;
      return reads === 1 ? Promise.resolve(new Response(null, { status: 503 })) : delayed.promise;
    }
  });
  try {
    const roster = f.host.querySelector('.overview-roster');
    await f.click('Повторить');
    expect(f.host.textContent).toContain('Обновляем показатели');
    expect(
      f.host.querySelector('[aria-label="Показатели за период"]')?.getAttribute('aria-busy'),
    ).toBe('true');
    expect(f.numbers()[0]).toBe('312');
    await act(() => vi.advanceTimersByTimeAsync(1400));
    const q = f.seen.find((q) => q.operation === 'local_report')!;
    await act(async () => delayed.resolve(Response.json(overviewReply(q))));
    expect(reads).toBe(2);
    expect(f.numbers()[1]).toBe('24');
    expect(f.host.querySelector('.overview-roster')).toBe(roster);
  } finally {
    f.close();
  }
});
