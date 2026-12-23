// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi, expect, test } from 'vitest';
import { MemberCard } from '../src/reports/participants/MemberCard';
import { LiveChanges } from '../src/shared/live/LiveChanges';
import { CabinetError, type CabinetClient } from '../src/shared/api';
import type { MemberRead } from '../../src/contracts/cabinet-participants';
import { testMember } from './member-fixture';
vi.mock('../src/reports/participants/MessageHistoryChart', () => ({
  default: () => <div>График</div>,
}));
test('период меняет статистику, замена фото закрывает оригинал, после скрытия и отзыва нет старых данных', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const data = testMember();
  let denied = false;
  const detail = vi.fn(async (q: MemberRead) => {
    if (denied) throw new CabinetError('forbidden', 'Нет доступа');
    if (q.operation === 'member_image') {
      if (q.key === 'drawing-2') throw new Error('Нет сети');
      return { base64: 'AQID', mediaType: 'image/jpeg' };
    }
    return {
      ...data,
      period: q.period,
      profile: { ...data.profile },
      gallery: { ...data.gallery, count: q.period === 'year' ? 12 : 3 },
    };
  });
  const client = { detail } as unknown as CabinetClient;
  const render = (stamp: string) =>
    root.render(
      <LiveChanges.Provider value={{ participants: stamp }}>
        <MemberCard
          chat={data}
          initialPeriod="year"
          user={data.user}
          view="owner"
          client={client}
          back={vi.fn()}
        />
      </LiveChanges.Provider>,
    );
  try {
    await act(async () => render('one'));
    await act(() => vi.dynamicImportSettled());
    expect(host.textContent).toContain('К озеру');
    expect(host.textContent).toContain('Нет миниатюры');
    expect(host.textContent).toContain('Рисунки за период · 12');
    await act(async () =>
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent === 'Месяц')!
        .click(),
    );
    expect(host.textContent).toContain('Рисунки за период · 3');
    await act(async () => host.querySelector<HTMLButtonElement>('.person-profile button')!.click());
    expect(document.querySelector('[role=dialog] img')).not.toBeNull();
    data.profile.picture = null;
    data.profile.pairs = [];
    await act(async () => render('two'));
    expect(document.querySelector('[role=dialog] img')).toBeNull();
    expect(host.textContent).toContain('Публичных ответов нет');
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    expect(host.querySelector('img')).toBeNull();
    denied = true;
    await act(async () => window.dispatchEvent(new Event('pageshow')));
    expect(host.textContent).toContain('Нет доступа к карточке');
    expect(host.textContent).not.toContain('Орлова');
    expect(detail).toHaveBeenLastCalledWith(
      expect.objectContaining({ period: 'month' }),
      expect.any(AbortSignal),
    );
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
