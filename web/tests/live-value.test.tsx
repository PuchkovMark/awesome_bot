// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { LiveValue } from '../src/shared/ui/LiveValue';

test('подсветка отмечает только новое число и учитывает настройку уменьшения движения', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  let reduced = false;
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }));
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate');
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel }));
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate });
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el);
  const render = (messages: number) =>
    act(async () =>
      root.render(
        <>
          <LiveValue>{messages}</LiveValue>
          <LiveValue>{0}</LiveValue>
        </>,
      ),
    );
  try {
    await render(9);
    await render(9);
    expect(animate).not.toHaveBeenCalled();
    await render(10);
    expect(animate.mock.contexts).toEqual([el.firstChild]);
    expect(animate).toHaveBeenCalledWith(
      [
        expect.objectContaining({ offset: 0 }),
        expect.objectContaining({ offset: 0.6 }),
        { backgroundColor: 'transparent' },
      ],
      { duration: 2500 },
    );
    expect(el.firstChild?.textContent).toBe('9');
    await render(10);
    expect(animate).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(150);
    });
    await render(11);
    expect(animate).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(49);
    });
    expect(el.firstChild?.textContent).toBe('9');
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(el.firstChild?.textContent).toBe('11');
    expect(el.firstElementChild?.querySelector('.live-value-enter')).toBeTruthy();
    await render(12);
    reduced = true;
    await render(13);
    expect(el.firstChild?.textContent).toBe('13');
    expect(el.firstElementChild?.querySelector('.live-value-enter')).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(el.firstChild?.textContent).toBe('13');
    expect(animate).toHaveBeenCalledTimes(3);
    expect(cancel).toHaveBeenCalledTimes(3);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    if (descriptor) Object.defineProperty(HTMLElement.prototype, 'animate', descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
