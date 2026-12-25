// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { controls } from './control-fixture';
import { Cabinet } from '../src/app/Cabinet';
import { createCabinetClient } from '../src/shared/api';
import { localHash } from '../src/shared/local-route';
import { group, overviewReply } from './overview-fixture';

test('после карточки и соседнего отчёта «Назад» возвращает фильтр, период и фокус на тёзку', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('scrollTo', vi.fn());
  history.replaceState(null, '', '/' + localHash({ ...group, section: 'members' }));
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const client = createCabinetClient(
    new URL(location.href),
    vi.fn(),
    vi.fn(),
    async (path, init) => {
      if (path === '/api/access') return Response.json({ role: 'local' });
      const q = JSON.parse(String(init?.body));
      return Response.json(q.operation === 'local_controls' ? controls : overviewReply(q));
    },
  );
  const query = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!;
  const search = () => host.querySelector<HTMLInputElement>('[aria-label="Поиск участников"]')!;
  const move = async (direction: 'back' | 'forward') =>
    act(async () => {
      const changed = new Promise<void>((resolve) => {
        window.addEventListener('hashchange', () => resolve(), { once: true });
      });
      history[direction]();
      await changed;
    });
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    await act(() => vi.dynamicImportSettled());
    await act(async () => query('[aria-label="Период таблицы"] button[value=month]').click());
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        search(),
        'Орлова',
      );
      search().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => query('.form-filter button:nth-child(3)').click());
    const row = () => query('.participant-link');
    expect(row().dataset.user).toBe('vk:1000');
    await act(async () => row().click());
    expect(host.querySelector('.person-heading')?.textContent).toContain('vk:1000');
    await move('back');
    expect(document.activeElement).toBe(row());
    await act(async () => query('#cabinet-section-activity').click());
    expect(
      location.href + JSON.stringify(history.state) + JSON.stringify(sessionStorage),
    ).not.toContain('Орлова');
    await move('back');
    expect(search().value).toBe('Орлова');
    expect(query('.form-filter [aria-pressed=true]').textContent).toContain('Без анкеты 45');
    expect(query('[aria-label="Период таблицы"] [aria-pressed=true]').value).toBe('month');
    expect(document.activeElement).toBe(row());
    await move('forward');
    expect(location.hash).toContain('section=activity');
    await move('back');
    expect(search().value).toBe('Орлова');
    await act(async () => query('#cabinet-section-rights').click());
    await act(() => vi.dynamicImportSettled());
    await move('back');
    expect(search().value).toBe('Орлова');
    expect(document.activeElement).toBe(row());
  } finally {
    act(() => root.unmount());
    host.remove();
    history.replaceState(null, '', '/');
    vi.unstubAllGlobals();
  }
}, 20000);
