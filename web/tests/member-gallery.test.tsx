// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi, expect, test } from 'vitest';
import { MemberGallery } from '../src/reports/participants/MemberGallery';
import type { CabinetClient } from '../src/shared/api';
import { testMember } from './member-fixture';
test('две миниатюры из 12, оригинал по клику. Системный возврат закрывает только просмотр', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const data = testMember();
  const detail = vi.fn(async () => ({ mediaType: 'image/jpeg', base64: 'AQID' }));
  const client = { detail } as unknown as CabinetClient;
  const render = () =>
    root.render(
      <MemberGallery
        rejected={new Set()}
        reject={vi.fn()}
        data={data}
        change={vi.fn()}
        client={client}
      />,
    );
  try {
    await act(async () => render());
    expect(host.textContent).toContain('Рисунки за период · 12');
    expect(host.querySelectorAll('img')).toHaveLength(2);
    expect(detail).toHaveBeenCalledTimes(2);
    expect(detail).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'drawing-2', preview: true }),
      expect.any(AbortSignal),
    );
    await act(async () => host.querySelector('button')!.click());
    expect(document.querySelector('[role=dialog] img')).not.toBeNull();
    expect(detail).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'drawing-1', preview: false }),
      expect.any(AbortSignal),
    );
    await act(async () => {
      history.back();
      await vi.waitFor(() => expect(history.state?.cabinetOverlay).toBeUndefined());
    });
    expect(document.querySelector('[role=dialog] img')).toBeNull();
    expect(host.querySelectorAll('img')).toHaveLength(2);
    data.gallery = { ...data.gallery, available: null, items: [] };
    await act(async () => render());
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain('Просмотр работ недоступен');
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
