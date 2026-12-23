import { useEffect, useEffectEvent } from 'react';
let serial = 0;
const stack: number[] = [];
export function useOverlayBack(open: boolean, close: () => boolean | void) {
  const dismiss = useEffectEvent(close);
  useEffect(() => {
    if (!open) return;
    const id = ++serial;
    stack.push(id);
    const state = { ...history.state, cabinetOverlay: id };
    history.pushState(state, '', location.href);
    let popped = false;
    function back(event: PopStateEvent) {
      if (stack.at(-1) !== id || event.state?.cabinetOverlay === id) return;
      event.stopImmediatePropagation();
      if (dismiss() === false) history.pushState(state, '', location.href);
      else popped = true;
    }
    window.addEventListener('popstate', back, true);
    return () => {
      window.removeEventListener('popstate', back, true);
      stack.splice(stack.indexOf(id), 1);
      if (!popped && history.state?.cabinetOverlay === id) history.back();
    };
  }, [open]);
}
