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

test('раскрытая анкета и версия фото сохраняются при смене периода, но не при снятии картинки', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const data = testMember();
  const year = Promise.withResolvers<void>();
  const original = Promise.withResolvers<void>();
  data.profile.pairs = Array.from({ length: 16 }, (_, i) => ({
    question: 'Вопрос ' + (i + 1),
    answer: 'Ответ ' + (i + 1),
  }));
  let previews = 0;
  const detail = vi.fn(async (q: MemberRead) => {
    if (q.operation === 'member_image') {
      if (q.key.startsWith('profile-')) {
        if (q.preview) previews++;
        else await original.promise;
      }
      return { base64: 'AQID', mediaType: 'image/jpeg' };
    }
    if (q.period === 'year') await year.promise;
    return { ...data, profile: { ...data.profile }, period: q.period };
  });
  const client = { detail } as unknown as CabinetClient;
  const render = async (stamp: string) =>
    act(async () =>
      root.render(
        <LiveChanges.Provider value={{ participants: stamp }}>
          <MemberCard
            client={client}
            chat={data}
            user={data.user}
            view="owner"
            initialPeriod="month"
            back={vi.fn()}
          />
        </LiveChanges.Provider>,
      ),
    );
  const click = async (label: string) =>
    act(async () =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.click(),
    );
  try {
    await render('a');
    await act(() => vi.dynamicImportSettled());
    expect(host.querySelectorAll('.person-fields dd')).toHaveLength(4);
    await click('Все ответы');
    const photo = host.querySelector('.person-profile img');
    const totals = host.querySelector('.person-totals');
    await click('Год');
    expect(host.querySelector('[aria-busy=true]')?.textContent).toContain('Обновляем данные');
    expect(host.querySelector('.person-totals')).toBe(totals);
    await act(async () => year.resolve());
    expect(host.querySelector('.person-profile img')).toBe(photo);
    expect(previews).toBe(1);
    expect(host.querySelectorAll('.person-fields dd')).toHaveLength(16);
    await click('Свернуть');
    expect(host.querySelectorAll('.person-fields dd')).toHaveLength(4);
    await act(async () => host.querySelector<HTMLButtonElement>('.person-profile button')!.click());
    data.profile.picture = null;
    await render('b');
    await act(async () => original.resolve());
    expect(document.querySelector('[role=dialog] img')).toBeNull();
    expect(host.querySelector('.person-profile img')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test('при отказе в доступе к оригиналу карточка и окно исчезают до повторной проверки прав', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const data = testMember();
  const checking = Promise.withResolvers<never>();
  let reads = 0;
  const detail = async (query: MemberRead) => {
    if (query.operation === 'member_card') return ++reads === 1 ? data : checking.promise;
    if (!query.preview) throw new CabinetError('forbidden', 'Нет доступа');
    return { base64: 'AQID', mediaType: 'image/jpeg' };
  };
  const denied = vi.fn();
  try {
    await act(async () =>
      root.render(
        <MemberCard
          chat={data}
          initialPeriod="year"
          user={data.user}
          view="owner"
          client={{ detail } as unknown as CabinetClient}
          back={vi.fn()}
          denied={denied}
        />,
      ),
    );
    await act(async () => host.querySelector<HTMLButtonElement>('.person-profile button')!.click());
    expect(document.querySelector('[role=dialog] img')).toBeNull();
    expect(host.textContent).not.toContain('К озеру');
    expect(reads).toBe(2);
    await act(async () => checking.reject(new CabinetError('forbidden', 'Нет доступа')));
    expect(denied).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

test('недоступный ключ фото перепроверяет карточку один раз, другой ключ загружается', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const data = testMember();
  data.gallery.items = [];
  const refused = 'profile-' + data.profile.picture;
  const detail = vi.fn(async (query: MemberRead) => {
    if (query.operation === 'member_card') return { ...data, profile: { ...data.profile } };
    if (query.key === refused) throw new CabinetError('forbidden', 'Файл недоступен');
    return { base64: 'AQID', mediaType: 'image/jpeg' };
  });
  const client = { detail } as unknown as CabinetClient;
  const render = (participants: string) =>
    root.render(
      <LiveChanges.Provider value={{ participants }}>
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
    expect(detail).toHaveBeenCalledTimes(3);
    expect(host.textContent).toContain('Изображение недоступно');
    expect(host.textContent).toContain('К озеру');
    data.profile.picture = 'fedcba9876543210';
    await act(async () => render('two'));
    expect(host.querySelector('.person-profile img')).not.toBeNull();
    expect(detail).toHaveBeenCalledTimes(5);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
