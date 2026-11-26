// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { Cabinet } from '../src/Cabinet';

afterEach(() => vi.unstubAllGlobals());

test('кабинет показывает приглашение после ответа 401', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
  const element = document.createElement('div');
  const root = createRoot(element);
  try {
    await act(async () => root.render(<Cabinet />));
    expect(element.textContent).toContain('аккаунт владельца');
  } finally {
    await act(async () => root.unmount());
  }
});
