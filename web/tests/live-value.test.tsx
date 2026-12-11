// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { LiveValue } from '../src/LiveValue';

test('подсветка отмечает только новое число и учитывает настройку уменьшения движения', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
    await render(10);
    expect(animate).toHaveBeenCalledTimes(1);
    await render(11);
    expect(animate).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(1);
    reduced = true;
    await render(12);
    expect(el.firstChild?.textContent).toBe('12');
    expect(animate).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    if (descriptor) Object.defineProperty(HTMLElement.prototype, 'animate', descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, 'animate');
    vi.unstubAllGlobals();
  }
});
