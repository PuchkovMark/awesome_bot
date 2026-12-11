import { useEffect, useRef } from 'react';

export function LiveValue({ children }: { children: string | number }) {
  const element = useRef<HTMLSpanElement>(null);
  const previous = useRef(children);
  useEffect(() => {
    if (previous.current === children) return;
    previous.current = children;
    if (document.hidden || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const animation = element.current?.animate?.(
      [
        { backgroundColor: 'var(--cabinet-value-highlight)', offset: 0 },
        { backgroundColor: 'var(--cabinet-value-highlight)', offset: 0.2 },
        { backgroundColor: 'transparent' },
      ],
      { duration: 900, easing: 'ease-out' },
    );
    return () => animation?.cancel();
  }, [children]);
  return (
    <span ref={element} className="live-value">
      {children}
    </span>
  );
}
