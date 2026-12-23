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
      { user: 'vk:12', revision: 'test', kind: 'ban', start: 1, until: null, outcome: 'unknown' },
    ],
    people: (['vk:10', 'vk:11'] as const).map((user) => ({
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
      { kind: 'lift', user: 'vk:12', revision: 'test' },
      expect.stringContaining('vk:12'),
    );
    await click('vk:10');
    expect(node.textContent).not.toContain('Снять права Пенька');
    await click('vk:11');
    await click('Мут');
    expect(save).toHaveBeenCalledOnce();
    const manual = node.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => manual.click());
    await click('Мут');
    expect(save).toHaveBeenCalledWith(
      { kind: 'mute', user: 'vk:11', at: null },
      expect.stringContaining('до ручного снятия'),
      undefined,
      expect.any(Function),
    );

    await act(async () => manual.click());
    const input = node.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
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
      { kind: 'mute', user: 'vk:11', at: deadline },
      expect.stringContaining('2030-01-09 12:30 (Europe/Moscow)'),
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
