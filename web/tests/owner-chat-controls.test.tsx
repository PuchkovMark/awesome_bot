// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ChatDetails } from '../src/chats/ChatDetails';
import { createCabinetClient } from '../src/shared/api';
import { passportSections } from '../../src/contracts/chat-passport';
import type { CabinetChat, CabinetQuery } from '../../src/contracts/cabinet-bot';
import type { ControlState } from '../../src/contracts/cabinet-controls';

const group: CabinetChat = {
  chatId: 'vk:2000000004',
  title: 'Клуб',
  generation: 2,
  revision: 1,
  kind: 'group',
  platform: 'vk',
  enabled: true,
  state: 'active',
  reason: null,
  mode: 'normal',
  images: 0,
  web: 0,
  startedAt: null,
};
const controls: ControlState = {
  token: 't'.repeat(43),
  mode: 'normal',
  greeting: true,
  invitation: false,
  welcomeText: 'Привет, {имя}!',
  legacyGreeting: false,
  questions: [],
  passport: passportSections.map((section) => ({
    section,
    text: section === 'rules' ? 'Тишина' : null,
    revision: 0,
  })),
  personas: [],
  persona: null,
  timezone: 'Europe/Moscow',
  quietHours: null,
  pausedUntil: null,
  autonomousDisabled: false,
  explanation: null,
  polls: [],
  pollMode: 'unavailable',
  moderation: false,
  complete: false,
  people: [],
  restrictions: [],
  drafts: [],
  pin: { known: false, canPin: false, current: null, preview: null, requests: [] },
  history: { count: 0, through: 0 },
};
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
});
function fixture() {
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  const queries: CabinetQuery[] = [];
  const back = vi.fn(),
    setTab = vi.fn(),
    denied = vi.fn();
  const client = createCabinetClient(
    new URL('http://localhost/'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const q: CabinetQuery = JSON.parse(String(init?.body));
      queries.push(q);
      if (q.operation === 'owner_prepare')
        return Response.json({ result: 'prepared', proof: 'p'.repeat(32) });
      if (q.operation === 'owner_controls')
        return Response.json({
          ...controls,
          welcomeText: q.generation === 2 ? controls.welcomeText : 'Новая группа',
        });
      if (q.operation === 'owner_change') return Response.json({ result: 'done', proof: null });
      return Response.json({ error: 'unavailable' }, { status: 503 });
    },
  );
  const render = async (
    chat: CabinetChat,
    section: 'controls' | 'passport' | 'behavior' = 'controls',
  ) =>
    act(async () => {
      root.render(
        <ChatDetails
          chat={chat}
          client={client}
          tab={section}
          setTab={setTab}
          denied={denied}
          back={back}
          refresh={vi.fn()}
        />,
      );
    });
  return {
    el,
    queries,
    render,
    back,
    setTab,
    denied,
    async close() {
      await act(async () => root.unmount());
      el.remove();
    },
  };
}
test('одно боковое меню открывает разделы группы, команды выполняются от имени владельца', async () => {
  const f = fixture();
  try {
    await f.render(group);
    await act(() => vi.dynamicImportSettled());
    expect(f.el.querySelector('[role=tab]')).toBeNull();
    expect(f.el.querySelector('nav [aria-current=page]')?.textContent).toBe('Приветствие и анкета');
    expect(
      [...f.el.querySelectorAll('nav button[id^="cabinet-section-"]')].map((b) => b.textContent),
    ).toEqual([
      'Подключение',
      'Лимиты',
      'Диагностика',
      'Обзор',
      'Участники',
      'Права и ограничения',
      'Сообщения и состав',
      'Работа Пенька',
      'Расход токенов',
      'Напоминания беседы',
      'Опросы',
      'Закрепления',
      'Приветствие и анкета',
      'Правила и паспорт',
      'Поведение Пенька',
      'Память и очистка',
    ]);
    expect(f.queries).toEqual([
      { operation: 'owner_controls', chatId: group.chatId, generation: 2 },
    ]);
    const toggle = f.el.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    await act(async () => toggle.click());
    expect(f.queries[1]).toMatchObject({
      operation: 'owner_change',
      chatId: group.chatId,
      generation: 2,
      action: { kind: 'greeting', enabled: false },
    });
    expect(f.el.textContent).toContain('Изменения сохранены');
    expect(f.queries.some((q) => q.operation.startsWith('local_'))).toBe(false);
  } finally {
    await f.close();
  }
});
test('пауза и выключение открывают восстановление, в личке управления нет', async () => {
  const f = fixture();
  try {
    await f.render({ ...group, enabled: false });
    expect(f.el.textContent).toContain('Пенёк выключен');
    await f.render({ ...group, state: 'uncertain', reason: 'startup' });
    expect(f.el.textContent).toContain('На паузе после запуска');
    await act(async () =>
      Array.from(f.el.querySelectorAll('button'))
        .find((b) => b.textContent === 'К беседе')!
        .click(),
    );
    expect(f.setTab).toHaveBeenCalledWith('details');
    await f.render({ ...group, kind: 'private', mode: null });
    expect(f.el.querySelector('#cabinet-section-welcome')).toBeNull();
    expect(f.queries).toEqual([]);
  } finally {
    await f.close();
  }
});

test('отмена перехода сохраняет правку, смена подключения сбрасывает форму', async () => {
  const f = fixture();
  try {
    await f.render(group);
    await act(() => vi.dynamicImportSettled());
    const input = f.el.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden])')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        input,
        'Черновик',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const prompt = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const list = Array.from(f.el.querySelectorAll('button')).find(
      (b) => b.textContent === 'Все диалоги',
    )!;
    input.focus();
    await act(async () => {
      list.focus();
      list.click();
    });
    expect(document.activeElement).toBe(input);
    expect(prompt).toHaveBeenCalledOnce();
    expect(f.back).not.toHaveBeenCalled();
    await act(async () =>
      f.el.querySelector<HTMLButtonElement>('#cabinet-section-details')!.click(),
    );
    expect(f.setTab).not.toHaveBeenCalled();
    expect(input.value).toBe('Черновик');
    await f.render({ ...group, generation: 3 });
    expect(f.el.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden])')!.value).toBe(
      'Новая группа',
    );
    expect(f.el.querySelector('[data-unsaved="true"]')).toBeNull();
  } finally {
    await f.close();
  }
});

test('подтверждение очистки принадлежит одной группе и закрывается при смене карточки', async () => {
  const f = fixture();
  try {
    await f.render(group);
    await act(() => vi.dynamicImportSettled());
    await act(async () =>
      f.el.querySelector<HTMLButtonElement>('#cabinet-section-passport')!.click(),
    );
    expect(f.setTab).toHaveBeenCalledWith('passport');
    await f.render(group, 'passport');
    await act(async () =>
      Array.from(f.el.querySelectorAll('button'))
        .find((b) => b.textContent === 'Очистить раздел')!
        .click(),
    );
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('Клуб');
    expect(f.queries.at(-1)).toMatchObject({ operation: 'owner_prepare', chatId: group.chatId });
    await f.render({ ...group, chatId: 'vk:2000000005', title: 'Другая беседа' });
    expect(document.querySelector('[role=dialog]')).toBeNull();
    expect(f.queries.some((q) => q.operation === 'owner_change')).toBe(false);
  } finally {
    await f.close();
  }
});

test('владелец может отменить уход с несохранёнными тихими часами', async () => {
  const f = fixture();
  try {
    await f.render(group);
    await act(() => vi.dynamicImportSettled());
    await act(async () =>
      f.el.querySelector<HTMLButtonElement>('#cabinet-section-behavior')!.click(),
    );
    expect(f.setTab).toHaveBeenCalledWith('behavior');
    await f.render(group, 'behavior');
    const input = f.el.querySelector<HTMLInputElement>('input[type=time]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        '22:11',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const prompt = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await act(async () =>
      f.el.querySelector<HTMLButtonElement>('#cabinet-section-welcome')!.click(),
    );
    expect(prompt).toHaveBeenCalledOnce();
    expect(f.el.querySelector<HTMLInputElement>('input[type=time]')?.value).toBe('22:11');
  } finally {
    await f.close();
  }
});
