// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import type {
  MemberMetrics,
  MemberRead,
  MemberUpdate,
} from '../../src/contracts/cabinet-participants';
import { validMemberResponse } from '../../src/contracts/member-response';
import { MemberCard } from '../src/reports/participants/MemberCard';
import { CabinetError, type CabinetClient } from '../src/shared/api';
import { LiveChanges } from '../src/shared/live/LiveChanges';
import { testMember, testMemberMetrics } from './member-fixture';

vi.mock('../src/reports/participants/MessageHistoryChart', () => ({
  default: () => <div>График</div>,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function openCard(first?: Promise<void>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const data = testMember();
  const check = Promise.withResolvers<void>();
  const permission = {
    chatId: data.chatId,
    user: data.user,
    view: data.view,
    generation: data.generation,
    period: data.period,
    from: data.from,
    offset: data.offset,
    profileVersion: data.profileVersion,
    drawings: data.gallery.items.map((item) => item.id),
    status: data.profile.status,
    through: data.through,
  };
  const stats = Promise.withResolvers<void>();
  const denied = vi.fn();
  let messages = data.activity.messages!;
  const detail = vi.fn(async (q: MemberRead | MemberUpdate) => {
    if (q.operation === 'member_image') return { base64: 'AQID', mediaType: 'image/jpeg' };
    if (q.operation === 'member_check') {
      await check.promise;
      return permission;
    }
    if (q.operation === 'member_stats') {
      const count = ++messages;
      if (count === 313) await stats.promise;
      const values: MemberMetrics = {
        ...testMemberMetrics(),
        activity: { ...data.activity, messages: count, name: 'Другое имя' },
        stats: {
          ...data.stats,
          actions: [
            { operation: 'drawing', outcome: 'delivered', amount: 11 },
            { operation: 'edit', outcome: 'delivered', amount: 2 },
            { operation: 'drawing', outcome: 'failed', amount: 3 },
          ],
        },
      };
      expect(validMemberResponse(q, values)).toBe(true);
      return values;
    }
    if (first) await first;
    return data;
  });
  const client = { detail } as unknown as CabinetClient;
  const render = (
    participants: string,
    profile = 'a',
    target: Partial<Pick<MemberRead, 'view' | 'user' | 'generation'>> = {},
  ) =>
    act(async () => {
      root.render(
        <LiveChanges.Provider value={{ participants, profile }}>
          <MemberCard
            client={client}
            chat={{ ...data, generation: target.generation ?? data.generation }}
            view={target.view ?? data.view}
            user={target.user ?? data.user}
            initialPeriod="year"
            back={vi.fn()}
            denied={denied}
          />
        </LiveChanges.Provider>,
      );
    });
  const calls = () => detail.mock.calls.map(([q]) => q.operation);
  function close() {
    act(() => root.unmount());
    host.remove();
  }
  return { host, check, permission, stats, denied, render, calls, close, detail };
}

test('статистика не допускает даже одно поле анкеты или галереи', () => {
  const data = testMember();
  const q = { ...data, operation: 'member_stats' as const };
  const metrics = testMemberMetrics();
  expect(validMemberResponse(q, metrics)).toBe(true);
  for (const key of ['profile', 'profileVersion', 'gallery'] as const)
    expect(validMemberResponse(q, { ...metrics, [key]: data[key] })).toBe(false);
});

function expectUnopened(f: ReturnType<typeof openCard>) {
  expect(f.host.textContent).not.toContain('К озеру');
  expect(f.host.querySelector('.person-contents, img')).toBeNull();
  expect(f.calls()).not.toContain('member_image');
}

test.each(['без изменений', 'удалена'])(
  'первый показ после двух сверок, анкета %s',
  async (state) => {
    const first = Promise.withResolvers<void>();
    const last = Promise.withResolvers<void>();
    const f = openCard(first.promise);
    try {
      await f.render('a');
      await f.render('a', 'b');
      await act(async () => first.resolve());
      expect(f.calls()).toEqual(['member_card', 'member_check']);
      expect(f.host.querySelector('[role=status]')?.textContent).toContain('Проверяем доступ');
      expectUnopened(f);
      f.detail.mockImplementationOnce(async () => {
        await last.promise;
        return f.permission;
      });
      await f.render('a', 'c');
      await act(async () => f.check.resolve());
      expect(f.calls()).toEqual(['member_card', 'member_check', 'member_check']);
      expectUnopened(f);
      if (state === 'удалена') {
        f.permission.profileVersion = 'c'.repeat(43);
        f.permission.status = 'empty';
        f.permission.drawings = [];
      }
      await act(async () => last.resolve());
      if (state === 'удалена') {
        expect(f.host.textContent).not.toContain('К озеру');
        expect(f.host.textContent).toContain('Обновить карточку');
        expect(f.calls()).not.toContain('member_image');
      } else {
        expect(f.host.textContent).toContain('К озеру');
        expect(f.calls().filter((op) => op === 'member_image')).toHaveLength(3);
      }
    } finally {
      f.close();
    }
  },
);

test.each(['forbidden', 'unavailable'] as const)(
  'отказ первой сверки %s исключает старый ответ',
  async (reason) => {
    const first = Promise.withResolvers<void>();
    const f = openCard(first.promise);
    try {
      await f.render('a');
      await f.render('b', 'b');
      await act(async () => first.resolve());
      expectUnopened(f);
      await act(async () => f.check.reject(new CabinetError(reason, 'Нет доступа')));
      expectUnopened(f);
      if (reason === 'forbidden') expect(f.denied).toHaveBeenCalledOnce();
      else {
        const retry = Array.from(f.host.querySelectorAll('button')).find(
          (b) => b.textContent === 'Повторить',
        );
        f.detail.mockRejectedValueOnce(new CabinetError('forbidden', 'Нет доступа'));
        await act(async () => retry!.click());
        expect(f.calls()).toEqual(['member_card', 'member_check', 'member_card']);
        expectUnopened(f);
        expect(f.denied).toHaveBeenCalledOnce();
      }
    } finally {
      f.close();
    }
  },
);

test.each([{ user: 'vk:185' }, { view: 'local' }, { generation: 2 }] as const)(
  'запоздалая сверка не открывает карточку после перехода %j',
  async (target) => {
    const first = Promise.withResolvers<void>();
    const f = openCard(first.promise);
    try {
      await f.render('a');
      await f.render('a', 'b');
      await act(async () => first.resolve());
      f.detail.mockRejectedValueOnce(new CabinetError('forbidden', 'Нет доступа'));
      await f.render('a', 'b', target);
      await act(async () => f.check.resolve());
      expect(f.calls()).toEqual(['member_card', 'member_check', 'member_card']);
      expectUnopened(f);
    } finally {
      f.close();
    }
  },
);

test('изменение состава не закрывает фото или анкету и не блокирует экран на время статистики', async () => {
  const f = openCard();
  try {
    await f.render('a');
    await act(() => vi.dynamicImportSettled());
    const photo = f.host.querySelector<HTMLButtonElement>('.person-profile button')!;
    await act(async () => photo.click());
    const image = document.querySelector('[role=dialog] img');
    expect(image).not.toBeNull();
    const before = f.calls().length;
    await f.render('b', 'b');
    expect(f.calls().slice(before)).toEqual(['member_check']);
    expect(f.host.querySelector('.person-contents[inert]')).toBeNull();
    expect(f.host.textContent).not.toContain('Проверяем доступ');
    expect(document.querySelector('[role=dialog] img')).toBe(image);
    await act(async () => f.check.resolve());
    expect(f.host.querySelector('[aria-busy=true]')).toBeNull();
    expect(f.host.textContent).not.toContain('Обновляем данные');
    expect(f.host.textContent).toContain('К озеру');
    expect(f.host.querySelector('.person-totals dd')?.textContent).toBe('312');
    await act(async () => f.stats.resolve());
    expect(f.host.querySelector('.person-totals dd')?.textContent).toBe('313');
    expect(f.host.querySelector('.person-gallery h3')?.textContent).toContain('13');
    expect(f.host.querySelectorAll('.person-gallery img')).toHaveLength(2);
    expect(f.host.querySelector('h2')?.textContent).toBe('Лена Орлова');
    expect(document.querySelector('[role=dialog] img')).toBe(image);
    expect(f.calls().slice(before)).toEqual(['member_check', 'member_stats']);
  } finally {
    f.close();
  }
});

test('серия отметок во время чтения приводит к одному дополнительному запросу', async () => {
  const f = openCard();
  try {
    await f.render('a');
    const before = f.calls().length;
    for (const stamp of ['b', 'c', 'd', 'e']) await f.render(stamp);
    expect(f.calls().slice(before)).toEqual(['member_stats']);
    expect(f.host.querySelector('[inert]')).toBeNull();
    await act(async () => f.stats.resolve());
    expect(f.calls().slice(before)).toEqual(['member_stats', 'member_stats']);
    expect(f.host.querySelector('.person-totals dd')?.textContent).toBe('314');
  } finally {
    f.close();
  }
});

test('по возвращении карточка закрыта до проверки последнего изменения прав', async () => {
  const f = openCard();
  try {
    await f.render('a');
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    await act(async () => window.dispatchEvent(new Event('pageshow')));
    expect(f.calls().at(-1)).toBe('member_check');
    const next = Promise.withResolvers<void>();
    f.detail.mockImplementationOnce(async () => {
      await next.promise;
      return f.permission;
    });
    await f.render('a', 'b');
    await act(async () => f.check.resolve());
    expect(f.calls().slice(-2)).toEqual(['member_check', 'member_check']);
    expect(f.host.querySelector('.person-contents[inert][aria-hidden=true]')).not.toBeNull();
    await act(async () => next.resolve());
    expect(f.host.querySelector('.person-contents[inert]')).toBeNull();
    expect(f.host.textContent).toContain('К озеру');
  } finally {
    f.close();
  }
});

test('отзыв доступа при фоновой сверке исключает поздний ответ статистики', async () => {
  const f = openCard();
  try {
    await f.render('a');
    await f.render('b');
    await f.render('c', 'c');
    await act(async () => f.check.reject(new CabinetError('forbidden', 'Нет доступа')));
    await act(async () => f.stats.resolve());
    expect(f.denied).toHaveBeenCalledOnce();
    expect(f.host.textContent).not.toContain('К озеру');
    expect(f.host.querySelector('.person-totals')).toBeNull();
    expect(f.host.querySelector('img')).toBeNull();
  } finally {
    f.close();
  }
});

test('после ошибки цифр повторяется только чтение статистики, предупреждение снимает успех', async () => {
  const f = openCard();
  try {
    await f.render('a');
    const before = f.calls().length;
    vi.useFakeTimers();
    await f.render('b');
    await act(async () => f.stats.reject(new Error('Нет связи')));
    expect(f.host.textContent).toContain('Показаны прежние данные');
    expect(f.host.querySelector('.person-totals dd')?.textContent).toBe('312');
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(f.host.textContent).not.toContain('Показаны прежние данные');
    expect(f.host.querySelector('.person-totals dd')?.textContent).toBe('314');
    expect(f.calls().slice(before)).toEqual(['member_stats', 'member_stats']);
  } finally {
    f.close();
  }
});

test('смена версии анкеты убирает фото и ответы, оставляет разрешённую активность', async () => {
  const f = openCard();
  try {
    await f.render('a');
    const before = f.calls().length;
    f.permission.profileVersion = 'b'.repeat(43);
    f.permission.status = 'empty';
    f.permission.drawings = [];
    await f.render('a', 'b');
    await act(async () => f.check.resolve());
    expect(f.host.textContent).toContain('Анкета изменилась');
    expect(f.host.textContent).not.toContain('К озеру');
    expect(f.host.querySelector('img')).toBeNull();
    expect(f.host.querySelector('.person-totals dd')?.textContent).toBe('312');
    expect(f.calls().slice(before)).toEqual(['member_check']);
  } finally {
    f.close();
  }
});

test('неудачная сверка скрывает содержимое даже при прежней ошибке статистики', async () => {
  const f = openCard();
  try {
    await f.render('a');
    await f.render('b');
    await act(async () => f.stats.reject(new Error('Нет связи')));
    await f.render('c', 'c');
    await act(async () => f.check.reject(new Error('Не удалось проверить права')));
    expect(f.host.textContent).toContain('Не удалось загрузить карточку');
    expect(f.host.textContent).not.toContain('К озеру');
    expect(f.host.querySelector('img')).toBeNull();
  } finally {
    f.close();
  }
});
