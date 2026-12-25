// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { test, expect, vi } from 'vitest';
import { MemberRights } from '../src/chats/controls/MemberRights';
import type { RightsProps } from '../src/chats/controls/Restrictions';
test('ограничения отсутствующего участника можно снять, тёзки различимы по ID', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const node = document.createElement('div'),
    root = createRoot(node);
  document.body.append(node);
  const save = vi.fn<RightsProps['save']>();
  const data: RightsProps['data'] = {
    timezone: 'Europe/Moscow',
    moderation: true,
    complete: true,
    restrictions: [
      {
        user: 'vk:3000000042',
        revision: 'test',
        kind: 'ban',
        start: 1,
        until: null,
        outcome: 'unknown',
      },
    ],
    people: (['vk:10', 'vk:30000000042'] as const).map((user) => ({
      user,
      name: 'Иван',
      role: 'member',
      present: true,
      canAssign: user !== 'vk:10',
      kickable: true,
      mutable: true,
      bot: user === 'vk:10' ? 'explicit' : 'none',
    })),
  };
  try {
    await act(async () => root.render(<MemberRights data={data} save={save} />));
    expect(node.textContent).toContain('Исключение не подтверждено');
    const click = async (label: string) =>
      act(async () =>
        Array.from(node.querySelectorAll<HTMLElement>('button,[role="button"]'))
          .find((el) => el.textContent?.includes(label))!
          .click(),
      );
    await click('Снять бан');
    expect(save).toHaveBeenCalledWith(
      { kind: 'lift', user: 'vk:3000000042', revision: 'test' },
      { text: expect.stringContaining('vk:3000000042'), decision: 'Снять бан' },
    );
    await click('vk:10');
    expect(node.textContent).not.toContain('Снять права Пенька');
    await click('vk:30000000042');
    expect(node.textContent).not.toContain('vk:3000000042');
    expect(node.textContent).toContain('Права Пенька');
    expect(node.textContent).toContain('Роль в VK');
    await click('Мут');
    expect(save).toHaveBeenCalledOnce();
    const manual = node.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => manual.click());
    await click('Мут');
    expect(save).toHaveBeenCalledWith(
      { kind: 'mute', user: 'vk:30000000042', at: null },
      expect.stringContaining('до ручного снятия'),
      undefined,
      expect.any(Function),
    );

    await act(async () => manual.click());
    const input = node.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        '2001-01-01T12:00',
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Мут');
    expect(save).toHaveBeenCalledTimes(2);
    expect(node.textContent).toContain('Укажите будущее время');
    const deadline = '2030-01-09T12:30';
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        deadline,
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('Мут');
    expect(save).toHaveBeenLastCalledWith(
      { kind: 'mute', user: 'vk:30000000042', at: deadline },
      expect.stringContaining('9 января 2030 г. в 12:30 · Europe/Moscow'),
      undefined,
      expect.any(Function),
    );
    expect(input.value).toBe(deadline);
    expect(input.closest('[data-unsaved="true"]')).not.toBeNull();
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await click('vk:10');
    expect(ask).toHaveBeenCalledOnce();
    expect(input.value).toBe(deadline);
    const onSuccess = save.mock.lastCall?.[3];
    await act(async () => onSuccess?.());
    expect(input.value).toBe('');
    expect(input.closest('[data-unsaved="true"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    node.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

test('из карточки тёзки нельзя снять мут другого человека даже после обновления состава', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const node = document.createElement('div');
  const root = createRoot(node);
  const save = vi.fn<RightsProps['save']>();
  const data: RightsProps['data'] = {
    timezone: 'UTC',
    moderation: true,
    complete: true,
    restrictions: [
      {
        user: 'vk:1003',
        revision: 'mute3',
        kind: 'mute',
        start: 1,
        until: null,
        outcome: 'confirmed',
      },
    ],
    people: (['vk:1000', 'vk:1003'] as const).map((user) => ({
      user,
      name: 'Анна Орлова',
      role: 'admin',
      present: true,
      canAssign: true,
      kickable: true,
      mutable: true,
      bot: 'none',
    })),
  };
  const render = async (user: string) =>
    act(async () => root.render(<MemberRights data={data} save={save} initialMember={user} />));
  try {
    await render('vk:1000');
    expect(node.textContent).not.toContain('Снять мут');
    expect(node.textContent).not.toContain('vk:1003');
    expect(node.querySelector('input[type=text]')).toBeNull();
    expect(save).not.toHaveBeenCalled();
    await render('vk:1003');
    expect(node.textContent).toContain('VK — Администратор');
    expect(node.textContent).toContain('Права Пенька — Без назначения');
    expect(node.textContent).toContain('Мут до ручного снятия');
    const lift = Array.from(node.querySelectorAll('button')).find(
      (b) => b.textContent === 'Снять мут',
    );
    await act(async () => lift!.click());
    expect(save.mock.calls[0]?.[0]).toEqual({ kind: 'lift', user: 'vk:1003', revision: 'mute3' });
    expect(save.mock.calls[0]?.[1]).toEqual({
      text: expect.stringContaining('Анна Орлова · vk:1003'),
      decision: 'Снять мут',
    });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
