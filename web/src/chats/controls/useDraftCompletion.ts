import { useLayoutEffect, useRef } from 'react';

// Каждая правка создаёт новую редакцию, даже при возврате к прежнему тексту.
export function useDraftCompletion<T extends object>(draft: T | undefined, clear: () => void) {
  const current = useRef(draft);
  useLayoutEffect(() => {
    current.current = draft;
    return () => {
      current.current = undefined;
    };
  }, [draft]);

  return () => {
    if (!current.current) return;
    if (current.current !== draft) return 'edited' as const;
    clear();
  };
}
