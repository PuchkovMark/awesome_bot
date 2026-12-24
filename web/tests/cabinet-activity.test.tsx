import { HistoryChart } from '../src/reports/HistoryChart';
// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { test, expect, vi } from 'vitest';
import { ActivityTable } from '../src/reports/activity/ActivityTable';
import { validReportReply } from '../../src/contracts/cabinet-report-response';
const model = { steps: '0', attempts: '0', errors: '0', tools: '0' };
const total = {
  requests: '2',
  images: '0',
  web: '0',
  quota: '0',
  queueFull: '0',
  flood: '0',
  expired: '0',
  interrupted: '0',
  waitingMs: 100,
  processingMs: 250,
  delivered: '0',
  partial: '0',
  unknown: '0',
  failed: '0',
  main: model,
  subagents: model,
  started: '0',
  finished: '0',
};
const base = {
  period: 'today',
  granularity: 'hour',
  from: 0,
  through: 1,
  startedAt: 0,
  requestsStartedAt: 0,
  operationsStartedAt: 0,
  operations: [],
  points: [],
} as const;
const query = {
  operation: 'local_report',
  section: 'activity',
  chatId: 'vk:2000000001',
  generation: 1,
  period: 'today',
} as const;
const valid = (patch: object) =>
  validReportReply(query, {
    section: 'activity',
    report: { ...base, total: { ...total, ...patch } },
  });
test('оба измерения необязательны только вместе, ноль согласован со средним', () => {
  expect(valid({})).toBe(true);
  expect(valid({ waitingCount: '1', processingCount: '2' })).toBe(true);
  expect(valid({ waitingCount: '1' })).toBe(false);
  for (const processingCount of ['-1', '1.5', 0, '0', null])
    expect(valid({ waitingCount: '2', processingCount })).toBe(false);
  expect(valid({ waitingCount: '0', waitingMs: null, processingCount: '1', processingMs: 0 })).toBe(
    true,
  );
});
test('количество обновляется вместе со средним, прежняя версия и измеренный ноль различимы', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'),
    root = createRoot(host);
  const render = (patch: {
    waitingCount?: string;
    processingCount?: string;
    waitingMs?: number | null;
    processingMs?: number | null;
  }) =>
    act(async () =>
      root.render(
        <ActivityTable
          data={{ ...base, points: [], operations: [], total: { ...total, ...patch } }}
        />,
      ),
    );
  try {
    await render({});
    expect(host.textContent).toContain('100 мс · число измерений неизвестно');
    await render({ waitingCount: '1', processingCount: '1' });
    expect(host.textContent).toContain('100 мс · 1 измерение');
    await render({ waitingCount: '2', processingCount: '1' });
    expect(host.textContent).toContain('100 мс · 2 измерения');
    expect(host.textContent).toContain('250 мс · 1 измерение');
    await render({ waitingCount: '0', waitingMs: null, processingCount: '1', processingMs: 0 });
    expect(host.textContent).toContain('Нет замеров · 0 измерений');
    expect(host.textContent).toContain('0 мс · 1 измерение');
    await render({ waitingCount: '9007199254740993', processingCount: '21' });
    expect(host.textContent?.replace(/\s/g, '')).toContain('9007199254740993измерения');
    expect(host.textContent).toContain('21 измерение');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

test('одна остановка Tab на графике, стрелки и кнопки выбирают соседний час', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    const points = Array.from({ length: 23 }, (_, i) => ({ at: i * 3600000, images: String(i) }));
    await act(async () =>
      root.render(<HistoryChart data={{ granularity: 'hour', points }} measure="images" />),
    );
    const buttons = host.querySelectorAll('button');
    expect([...buttons].filter((b) => b.tabIndex === 0)).toEqual([buttons[22]]);
    await act(async () => buttons[22]!.focus());
    await act(async () => {
      buttons[22]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(document.activeElement).toBe(buttons[21]);
    expect(buttons[21]!.tabIndex).toBe(0);
    expect(host.querySelector('figcaption strong')?.textContent).toBe('21');
    await act(async () => buttons[24]!.click());
    expect(buttons[22]!.tabIndex).toBe(0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
