import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';

function motionAllowed() {
  return !document.hidden && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

// При смене периода сразу показываем новое число. Задержка и подсветка
// нужны только для обновлений одного и того же показателя.
export const LiveValuePeriod = createContext<string | undefined>(undefined);

export function LiveValue({ children }: { children: string | number }) {
  const period = useContext(LiveValuePeriod);
  return <DisplayedValue key={period}>{children}</DisplayedValue>;
}

function DisplayedValue({ children }: { children: string | number }) {
  const element = useRef<HTMLSpanElement>(null);
  const latest = useRef(children);
  const timer = useRef<number>(undefined);
  const highlight = useRef<Animation>(undefined);
  const [display, setDisplay] = useState({ value: children, animate: false });
  useLayoutEffect(() => {
    if (latest.current === children) return;
    latest.current = children;
    highlight.current?.cancel();
    const node = element.current;
    if (!node?.animate || !motionAllowed()) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
      highlight.current = undefined;
      setDisplay({ value: children, animate: false });
      return;
    }
    highlight.current = node.animate(
      [
        { backgroundColor: 'var(--cabinet-value-highlight)', offset: 0 },
        { backgroundColor: 'var(--cabinet-value-highlight)', offset: 0.6, easing: 'ease-out' },
        { backgroundColor: 'transparent' },
      ],
      { duration: 2500 },
    );
    if (timer.current !== undefined) return;
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      const value = latest.current;
      const animate = motionAllowed();
      setDisplay((shown) => (shown.value === value ? shown : { value, animate }));
    }, 200);
  }, [children]);
  useLayoutEffect(
    () => () => {
      window.clearTimeout(timer.current);
      highlight.current?.cancel();
    },
    [],
  );
  return (
    <span ref={element} className="live-value">
      <span key={display.value} className={display.animate ? 'live-value-enter' : undefined}>
        {display.value}
      </span>
    </span>
  );
}
