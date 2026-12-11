import { useSyncExternalStore } from 'react';

type Mode = 'light' | 'dark';
const key = 'cabinet-theme';

function mode(): Mode {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}
function apply(value: Mode) {
  document.documentElement.dataset.theme = value;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', value === 'light' ? '#f5f7f4' : '#121815');
  window.dispatchEvent(new Event(key));
}
export function setAppearance(value: Mode) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* В закрытом WebView достаточно выбора на время сеанса. */
  }
  apply(value);
}
function subscribe(notify: () => void) {
  const storage = (event: StorageEvent) => {
    if (
      (event.key === key || event.key === null) &&
      mode() !== (event.newValue === 'light' ? 'light' : 'dark')
    )
      apply(event.newValue === 'light' ? 'light' : 'dark');
  };
  window.addEventListener(key, notify);
  window.addEventListener('storage', storage);
  return () => {
    window.removeEventListener(key, notify);
    window.removeEventListener('storage', storage);
  };
}
export function useAppearance() {
  return useSyncExternalStore(subscribe, mode);
}
