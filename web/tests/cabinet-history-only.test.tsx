// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { Memory } from '../src/chats/controls/Memory';
import type { ControlState } from '../../src/contracts/cabinet-controls';

test.each([0, 1, 7])('доступна только явная очистка истории при числе записей %s', (count) => {
  const el = document.createElement('div');
  const root = createRoot(el);
  const save = vi.fn();
  const history = { count, through: count + 3 };
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    act(() => root.render(<Memory data={{ history } as ControlState} save={save} />));
    expect(el.querySelector('input')).toBeNull();
    expect(el.textContent).not.toMatch(/тему|название темы/iu);
    expect(el.textContent).toContain('Записей в истории Пенька — ' + count);
    expect(el.textContent).toContain(
      count ? 'Новые сообщения после запроса сохранятся' : 'В журнале нет записей для очистки',
    );
    const buttons = el.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    const button = buttons[0]!;
    expect(button.textContent).toBe('Очистить историю');
    expect(button.disabled).toBe(count === 0);
    act(() => button.click());
    if (count)
      expect(save).toHaveBeenCalledWith(
        { kind: 'clearHistory', ...history },
        expect.stringContaining('Отменить очистку нельзя'),
      );
    else expect(save).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
