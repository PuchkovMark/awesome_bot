// @vitest-environment jsdom
import { act, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { localHash, localRoute } from '../src/shared/local-route';
import { MemberDirectory } from '../src/reports/participants/MemberDirectory';
import { useDirectoryPosition } from '../src/app/cabinet-selection';
import { testMember } from './member-fixture';
import type { MemberPage, MemberReport } from '../../src/contracts/cabinet-participants';

test.each([
  { remaining: true, search: false, target: '[data-user="vk:185"]' },
  { remaining: false, search: false, target: 'h3' },
  { remaining: false, search: true, target: 'input' },
])(
  'возврат после изменения фильтра сохраняет фокус на $target',
  ({ remaining, search, target }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('scrollTo', vi.fn());
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const { activity, user } = testMember();
    const neighbor = { ...activity, user: 'vk:185' as const };
    const before = { members: [activity, neighbor] };
    const after = { members: remaining ? [neighbor] : [] };
    function List({
      report,
      selected,
    }: {
      report: Pick<MemberReport, 'members'>;
      selected?: string;
    }) {
      const position = useDirectoryPosition(selected, report);
      const rows = useRef<HTMLDivElement>(null);
      useLayoutEffect(() => position.restore(rows.current!));
      return (
        <section hidden={!!selected}>
          <p ref={position.notice} role="status" />
          <h3 tabIndex={-1}>Анкеты сейчас</h3>
          <input />
          <div ref={rows}>
            {report.members.map(({ user }) => (
              <button key={user} data-user={user} className="participant-link">
                {user}
              </button>
            ))}
          </div>
        </section>
      );
    }
    try {
      act(() => root.render(<List report={before} selected={user} />));
      act(() => root.render(<List report={before} />));
      expect(document.activeElement).toBe(host.querySelector('button'));
      if (search) host.querySelector('input')!.focus();
      act(() => root.render(<List report={after} />));
      expect(document.activeElement).toBe(host.querySelector(target));
      expect(host.querySelector('[role=status]')?.textContent).toContain('Участника больше нет');
    } finally {
      act(() => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);

test.each(['local', 'owner'])(
  'ссылка на анкету относится только к разделу участников и своей беседе (%s)',
  (view) => {
    const hash =
      '#chat=vk%3A2000000022&generation=9&member=vk%3A125&section=members' +
      (view === 'owner' ? '&view=owner' : '');
    const route = localRoute(hash);
    expect(route).toMatchObject({ member: 'vk:125', generation: 9, chatId: 'vk:2000000022' });
    expect(localHash(route)).toBe(hash);
    expect(localRoute(hash.replace('members', 'rights'))).toBeUndefined();
    expect(localRoute(hash + '&member=vk%3A8')).toBeUndefined();
    expect(localRoute(hash.replace('vk%3A125', '125'))).toBeUndefined();
  },
);
test('поиск и статус работают вместе, номер страницы сбрасывается, старый сервер не предлагает поиск', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let state: MemberPage | undefined;
  function List({ legacy = false }) {
    const [page, change] = useState<MemberPage>({
      offset: 50,
      limit: 25,
      direction: 'asc',
      sort: 'requests',
      directory: { search: '', form: 'all' },
    });
    state = page;
    return (
      <MemberDirectory
        page={page}
        change={change}
        report={
          {
            rosterComplete: false,
            totalMembers: 2,
            missingNames: true,
            ...(!legacy && { forms: { all: 120, filled: 73, empty: 47, unknown: 0 } }),
          } as MemberReport
        }
      />
    );
  }
  try {
    await act(async () => root.render(<List />));
    expect(host.textContent).toContain('Заполнили 73');
    const input = host.querySelector('input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '125');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(() => vi.advanceTimersByTime(250));
    expect(state).toMatchObject({ offset: 0, directory: { search: '125', form: 'all' } });
    expect(host.textContent).toContain('по ID');
    act(() => host.querySelectorAll('button')[2]!.click());
    expect(state).toMatchObject({
      limit: 25,
      sort: 'requests',
      directory: { search: '125', form: 'empty' },
    });
    await act(async () => root.render(<List legacy />));
    expect(host.querySelector('input')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
