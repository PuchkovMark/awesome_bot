// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { test, expect, vi } from 'vitest';
import { CabinetNavigation } from '../src/app/CabinetNavigation';
import { localHash, localRoute, editors } from '../src/shared/local-route';
const chat = { chatId: 'vk:2000000001', generation: 4 } as const;
test('открытое мобильное меню показывает название группы и действующую роль', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: true }),
  );
  const push = vi.spyOn(window.history, 'pushState').mockImplementation(() => {});
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const place = {
    view: 'local',
    title: 'Озёрный клуб любителей дальних походов и весенних путешествий',
    role: 'Администратор Пенька',
    back: vi.fn(),
    section: 'overview',
    choose: vi.fn(),
  } as const;
  try {
    await act(async () =>
      root.render(
        <CabinetNavigation view="local" place={place}>
          Обзор
        </CabinetNavigation>,
      ),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Открыть меню"]')!.click(),
    );
    const label = document.querySelector('.cabinet-drawer .nav-chat');
    expect(label?.textContent).toContain(place.title);
    expect(label?.querySelector('small')?.textContent).toBe(place.role);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    push.mockRestore();
    vi.unstubAllGlobals();
  }
});

test('у каждой страницы есть однозначная ссылка, у старой ссылки нет роли владельца', () => {
  for (const section of [
    ...editors,
    'members',
    'overview',
    'conversation',
    'activity',
    'tokens',
  ] as const) {
    const route = { ...chat, section };
    expect(localRoute(localHash(route))).toEqual(route);
    const owner = { ...route, view: 'owner' } as const;
    expect(localRoute(localHash(owner))).toEqual(owner);
  }
  const legacy = { ...chat, section: 'controls' } as const;
  expect(localRoute(localHash(legacy))).toEqual(legacy);
  expect(localRoute(localHash(legacy) + '&section=rights')).toBeUndefined();
  expect(localRoute(localHash(legacy).replace('controls', 'budget'))).toBeUndefined();
  expect(localRoute('#section=mine&chat=vk%3A11')).toBeUndefined();
});
test('панель доступна с клавиатуры, при сворачивании данные и несохранённый ввод остаются на месте', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const choose = vi.fn();
  const place = {
    view: 'local',
    title: 'Беседа',
    role: 'Создатель беседы',
    back: vi.fn(),
    section: 'members',
    choose,
  } as const;
  try {
    await act(async () =>
      root.render(
        <CabinetNavigation view="local" place={place}>
          <input data-unsaved="true" defaultValue="черновик" />
        </CabinetNavigation>,
      ),
    );
    expect(document.activeElement?.textContent).toBe('Участники');
    const input = host.querySelector('input');
    expect(host.querySelector('#cabinet-section-diagnostics')).toBeNull();
    expect(host.querySelector('[role=tab]')).toBeNull();
    const click = (selector: string) =>
      act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
    await click('[aria-label="Свернуть меню"]');
    expect(
      host.querySelector('aside')?.inert || host.querySelector('aside')?.hasAttribute('inert'),
    ).toBeTruthy();
    await click('[aria-label="Открыть меню"]');
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await click('#cabinet-section-activity');
    expect(choose).not.toHaveBeenCalled();
    expect(host.querySelector('input')).toBe(input);
    ask.mockReturnValue(true);
    await click('#cabinet-section-activity');
    expect(choose).toHaveBeenCalledWith('activity');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
