// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Cabinet } from '../src/app/Cabinet';
import { createCabinetClient } from '../src/shared/api';
import { ChatDetails } from '../src/chats/ChatDetails';
import type { CabinetChat, CabinetQuery } from '../../src/contracts/cabinet-bot';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
});
afterEach(() => vi.unstubAllGlobals());

test.each(['http://localhost/', 'http://localhost/mini?vk_app_id=42&sign=fixture'])(
  'некорректная локальная ссылка открывает выбор группы, %s',
  (address) => {
    for (const hash of [
      '#chat=vk:2000000008&generation=3&section=secret',
      '#chat=vk:2000000008&generation=1e2&section=activity',
      '#chat=vk:2000000008&generation=2&section=activity&section=tokens',
    ]) {
      const client = createCabinetClient(new URL(address + hash), vi.fn(), vi.fn(), vi.fn());
      expect(client.initialRoute).toBeUndefined();
      expect(client.invalidRoute).toBe(true);
    }
  },
);

test('вход восстанавливает только внутренний маршрут, подписанные параметры Mini Apps не сохраняются в адресе', async () => {
  const hash = '#chat=vk%3A2000000008&generation=3&section=tokens';
  const navigate = vi.fn();
  const fetcher = vi.fn(async () => Response.json({ url: 'https://id.vk.ru/authorize' }));
  const site = createCabinetClient(new URL('http://localhost/' + hash), vi.fn(), navigate, fetcher);
  await site.signIn();
  const replace = vi.fn();
  const returned = createCabinetClient(
    new URL('http://localhost/auth/return?code=synthetic'),
    replace,
    vi.fn(),
  );
  expect(returned.initialRoute).toEqual({
    chatId: 'vk:2000000008',
    generation: 3,
    section: 'tokens',
  });
  expect(replace).toHaveBeenCalledWith('/' + hash);
  expect(sessionStorage.getItem('cabinet-return-route')).toBeNull();
  const miniReplace = vi.fn();
  const mini = createCabinetClient(
    new URL('https://app.example/mini?vk_app_id=1&sign=synthetic' + hash),
    miniReplace,
    vi.fn(),
  );
  expect(mini.initialRoute).toEqual(returned.initialRoute);
  expect(miniReplace).toHaveBeenCalledWith('/mini' + hash);
});

test('переключение темы сохраняет экран, выбор и доступно при закрытом хранилище', async () => {
  const fetcher = vi.fn(async () => Response.json({ state: 'signin' }));
  const client = createCabinetClient(new URL('http://localhost'), vi.fn(), vi.fn(), fetcher);
  const host = document.createElement('div'),
    root = createRoot(host);
  delete document.documentElement.dataset.theme;
  localStorage.removeItem('cabinet-theme');
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    const toggle = (label: string) =>
      host.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]')!;
    const calls = fetcher.mock.calls.length;
    await act(async () => toggle('Включить светлую тему').click());
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('cabinet-theme')).toBe('light');
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      await act(async () => toggle('Включить тёмную тему').click());
      expect(document.documentElement.dataset.theme).toBe('dark');
      await act(async () =>
        window.dispatchEvent(
          new StorageEvent('storage', { key: 'cabinet-theme', newValue: 'light' }),
        ),
      );
      expect(toggle('Включить тёмную тему')).toBeTruthy();
    } finally {
      blocked.mockRestore();
    }
    expect(fetcher.mock.calls.length).toBe(calls);
  } finally {
    await act(async () => root.unmount());
    delete document.documentElement.dataset.theme;
    localStorage.removeItem('cabinet-theme');
  }
});

test('карточка сохраняет поля при обновлении и спрашивает подтверждение перед выключением', async () => {
  const chat: CabinetChat = {
    chatId: 'vk:2000000003',
    generation: 7,
    title: 'Беседа для проверки',
    platform: 'vk',
    kind: 'group',
    state: 'active',
    mode: 'normal',
    enabled: true,
    reason: null,
    revision: 1,
    startedAt: null,
    images: 0,
    web: 0,
  };
  let enabled = true;
  let delayReads = false;
  const nextRead = Promise.withResolvers<void>();
  const changes: CabinetQuery[] = [];
  const client = createCabinetClient(
    new URL('http://localhost'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const query: CabinetQuery = JSON.parse(String(init?.body));
      if (query.operation === 'diagnostics')
        return Response.json({ delivered: null, latest: null });
      if (delayReads) await nextRead.promise;
      if (query.operation === 'budget') {
        return Response.json({
          total: {
            limit: delayReads ? 8000 : 10000,
            configured: delayReads ? 8000 : 10000,
            defaultLimit: '2500000',
            confirmed: 0,
            reserved: 0,
            remaining: 10000,
            incompleteAttempts: 0,
          },
          initiative: null,
          period: { from: 0, through: 1 },
          images: { remaining: 2, limit: 2, authorLimit: 1, decline: null },
        });
      }
      if (query.operation === 'set_chat_enabled') {
        changes.push(query);
        enabled = query.enabled;
        return Response.json({ state: 'done' });
      } else if (query.operation !== 'settings') throw Error('Неожиданная операция');
      return Response.json({ enabled, mode: 'normal' });
    },
  );
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  const changed = vi.fn();
  try {
    const render = (tab: 'details' | 'budget') =>
      act(async () =>
        root.render(
          <ChatDetails
            chat={chat}
            client={client}
            back={vi.fn()}
            tab={tab}
            setTab={vi.fn()}
            refresh={changed}
          />,
        ),
      );
    await render('budget');
    const limit = element.querySelector<HTMLInputElement>('input[name="limit"]')!;
    expect(element.textContent).toContain('Штатный');
    await act(async () => limit.focus());
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        limit,
        '4200',
      );
      limit.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(limit.closest('form')?.dataset.unsaved).toBe('true');

    delayReads = true;
    await act(async () =>
      Array.from(element.querySelectorAll('button'))
        .find((button) => button.textContent === 'Обновить карточку')!
        .click(),
    );

    expect(element.querySelector('input')).toBe(limit);
    await act(async () => {
      nextRead.resolve();
    });
    expect(element.querySelector<HTMLInputElement>('input')?.value).toBe('4200');
    expect(document.activeElement).toBe(limit);
    expect(element.textContent).toContain('Предел изменился');
    expect(
      limit.closest('form')!.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled,
    ).toBe(true);
    delayReads = false;
    await render('details');
    const toggle = element.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
    const open = async () => {
      await act(async () => toggle.click());
      return document.querySelector<HTMLElement>('[role="dialog"]')!;
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const dialog = await open();
    expect(dialog.textContent).toContain(chat.title);
    expect(dialog.textContent).toContain('записывать новые сообщения в журнал');
    expect(changes).toHaveLength(0);
    await act(async () => dialog.querySelector('button')!.click());
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(changes).toHaveLength(0);
    const confirm = (await open()).querySelectorAll('button')[1]!;
    await act(async () => {
      confirm.click();
      confirm.click();
    });
    expect(changes).toEqual([
      {
        operation: 'set_chat_enabled',
        enabled: false,
        chatId: chat.chatId,
        generation: 7,
        requestId: expect.any(String),
      },
    ]);
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(toggle.textContent).toBe('Включить бота');
    await act(async () => toggle.click());
    expect(changes).toHaveLength(2);
    expect(changes[1]).toMatchObject({
      operation: 'set_chat_enabled',
      enabled: true,
      chatId: chat.chatId,
      generation: 7,
    });
    expect(toggle.textContent).toBe('Выключить бота');
    expect(changed).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    element.remove();
  }
});

test.each(['http://localhost/', 'https://cabinet.example/auth/return'])(
  'возврат VK ID на %s очищает адрес и выдаёт один результат при повторном чтении',
  async (callback) => {
    const replace = vi.fn();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ role: 'owner' }))
      .mockResolvedValueOnce(Response.json({ role: 'owner' }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const client = createCabinetClient(
      new URL(callback + '?state=test&code=private&device_id=device'),
      replace,
      vi.fn(),
      fetcher,
    );
    expect(replace).toHaveBeenCalledWith('/');
    expect(await Promise.all([client.load(), client.load()])).toEqual(['owner', 'owner']);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/auth/vk-id/finish');
    expect(await client.logout()).toBe('signin');
  },
);

test('кабинет показывает приглашение после ответа 401', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
  const element = document.createElement('div');
  const root = createRoot(element);
  const client = createCabinetClient(new URL('http://localhost:5173'), vi.fn(), vi.fn());
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    expect(element.textContent).toContain('аккаунтом VK');
  } finally {
    await act(async () => root.unmount());
  }
});

test('встроенный кабинет входит и выходит без cookie, повторный рендер не обменивает подпись ещё раз', async () => {
  const fetcher = vi.fn(async (url: RequestInfo | URL, options?: RequestInit) => {
    expect(options?.credentials).toBe('omit');
    const authorization = new Headers(options?.headers).get('authorization');
    if (url === '/api/auth/mini') {
      expect(authorization).toBeNull();
      expect(JSON.parse(String(options?.body))).toEqual({ launch: '?vk_app_id=42&sign=signed' });
      return Response.json({ token: 'ephemeral' });
    }
    expect(authorization).toBe('Bearer ephemeral');
    if (url === '/api/cabinet') {
      if (JSON.parse(String(options?.body)).operation === 'watch')
        return Response.json({ cursor: 'first', changes: { list: 'one' } });
      return Response.json({ chats: [], next: null, day: 0, through: 1 });
    }
    return url === '/api/logout'
      ? new Response(null, { status: 204 })
      : Response.json({ role: 'owner' });
  });
  const replace = vi.fn();
  const client = createCabinetClient(
    new URL('https://cabinet.example/?vk_app_id=42&sign=signed'),
    replace,
    vi.fn(),
    fetcher,
    true,
  );
  const element = document.createElement('div');
  const root = createRoot(element);
  // Проверяем ручные действия до очередного фонового запроса.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    await act(async () => root.render(<Cabinet client={client} />));
    expect(replace).toHaveBeenCalledWith('/mini');
    expect(element.textContent).toContain('Владелец Пенька');
    expect(await client.load()).toBe('owner');
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      '/api/auth/mini',
      '/api/access',
      '/api/cabinet',
      '/api/cabinet',
    ]);
    expect(
      fetcher.mock.calls
        .filter(([url]) => url === '/api/cabinet')
        .map(([, opt]) => JSON.parse(String(opt?.body)).operation),
    ).toEqual(['watch', 'chats']);
    expect(element.textContent).toContain('Подключённых диалогов пока нет.');
    const logout = [...element.querySelectorAll('button')].find(
      (button) => button.textContent === 'Выйти',
    )!;
    await act(async () => logout.click());
    expect(element.textContent).toContain('снова откройте');
    expect(
      [...element.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Включить светлую тему']);
    expect(await client.read()).toBe('reopen');
    expect(fetcher).toHaveBeenCalledTimes(5);
  } finally {
    vi.useRealTimers();
    await act(async () => root.unmount());
  }
});

test('чужой аккаунт внутри VK видит отказ, после потери параметров предлагается заново открыть приложение', async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ error: 'forbidden' }, { status: 403 }));
  const embedded = createCabinetClient(
    new URL('https://cabinet.example/?sign=test'),
    vi.fn(),
    vi.fn(),
    fetcher,
    true,
  );
  expect(await embedded.load()).toBe('denied');
  expect(await embedded.signIn()).toBe('reopen');
  const reloaded = createCabinetClient(
    new URL('https://cabinet.example/mini'),
    vi.fn(),
    vi.fn(),
    fetcher,
  );
  expect(await reloaded.load()).toBe('reopen');
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]![1]).toMatchObject({ credentials: 'omit' });
});

test('кабинет объясняет слишком большое отставание часов сервера при входе из VK', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      Response.json({ error: 'invalid_launch', detail: 'server_clock' }, { status: 401 }),
    );
  const client = createCabinetClient(
    new URL('https://cabinet.example/mini?sign=test'),
    vi.fn(),
    vi.fn(),
    fetcher,
  );
  const element = document.createElement('div');
  const root = createRoot(element);
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    expect(element.querySelector('[role="status"]')?.textContent).toContain(
      'Часы сервера кабинета отстают',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
  }
});

test.each([
  ['https://test-only.a.tuna.free', true],
  ['https://cabinet.example', false],
])('запросы Mini Apps к API через %s получают JSON без cookie', async (origin, onTuna) => {
  const fetcher = vi.fn(async (path: RequestInfo | URL, options?: RequestInit) => {
    const headers = new Headers(options?.headers);
    expect(options?.credentials).toBe('omit');
    expect(headers.has('tuna-skip-browser-warning')).toBe(onTuna);
    expect(headers.get('accept')).toBe('application/json');
    if (path === '/api/auth/mini') {
      expect(headers.has('authorization')).toBe(false);
      return Response.json({ token: 'test-session' });
    }
    expect(headers.get('authorization')).toBe('Bearer test-session');
    if (path === '/api/access') return Response.json({ role: 'owner' });
    return Response.json({ chats: [], day: 0, through: 1, next: null });
  });
  const client = createCabinetClient(
    new URL('/mini?sign=test', origin),
    vi.fn(),
    vi.fn(),
    fetcher,
    true,
  );
  expect(await client.load()).toBe('owner');
  expect(await client.chats(null)).toMatchObject({ chats: [] });
});

test('при ошибке адреса внутри VK кабинет показывает только адрес своей страницы', async () => {
  const address = new URL('/?vk_app_id=42&sign=test-signature', window.location.origin);
  const client = createCabinetClient(
    address,
    vi.fn(),
    vi.fn(),
    vi.fn().mockResolvedValue(Response.json({ error: 'wrong_origin' }, { status: 403 })),
    true,
  );
  const element = document.createElement('div');
  const root = createRoot(element);
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    const status = element.querySelector('[role="status"]')?.textContent;
    expect(status).toContain(`Адрес кабинета внутри VK — ${address.origin}.`);
    expect(status).toContain('URL для разработки');
    expect(status).not.toContain('test-signature');
    expect(status).not.toContain('VK ID');
  } finally {
    await act(async () => root.unmount());
  }
});

test('список отличает недоступный источник, частичные сутки, нулевые и отсутствующие сведения', async () => {
  let available = false;
  const fetcher: typeof fetch = async (path) => {
    if (path === '/api/access') return Response.json({ role: 'owner' });
    if (!available) return Response.json({ error: 'unavailable' }, { status: 503 });
    const row = {
      platform: 'vk',
      generation: 1,
      revision: 0,
      state: 'active',
      kind: 'group',
      mode: 'normal',
      enabled: true,
      reason: null,
      startedAt: 0,
      images: 0,
      web: 0,
    };
    return Response.json({
      day: 0,
      through: 3_600_000,
      next: null,
      chats: [
        { ...row, chatId: 'vk:2000000001', title: 'Нули' },
        {
          ...row,
          chatId: 'vk:2000000002',
          title: 'Пауза',
          state: 'uncertain',
          reason: 'first_seen',
          startedAt: 600_000,
          images: 2,
          web: 1,
        },
        { ...row, chatId: 'vk:17', title: null, kind: 'private', mode: null, startedAt: null },
      ],
    });
  };
  const client = createCabinetClient(new URL('http://localhost'), vi.fn(), vi.fn(), fetcher);
  const element = document.createElement('div');
  const root = createRoot(element);
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    expect(element.textContent).toContain('Не удалось загрузить список диалогов');
    available = true;
    await act(async () =>
      Array.from(element.querySelectorAll('button'))
        .find((b) => b.textContent === 'Обновить список')!
        .click(),
    );
    const rows = element.querySelectorAll('.chat-list > li');
    expect(rows[0]!.textContent).toMatch(/С картинками 0.*С веб-поиском 0/);
    expect(rows[1]!.textContent).toContain('Данные с 00:10:00 UTC');
    expect(rows[1]!.textContent).toContain('Подключение обнаружено впервые.');
    expect(rows[2]!.textContent).toMatch(/Личный диалог.*Нет данных/);
  } finally {
    await act(async () => root.unmount());
  }
});

test('счётчик открывает активность за сегодня, токены сохраняют период, отдельный расход и неизвестный выход', async () => {
  const base = Date.UTC(2026, 11, 11);
  const row = {
    chatId: 'vk:2000000001',
    generation: 1,
    revision: 0,
    kind: 'group',
    state: 'active',
    mode: 'normal',
    enabled: true,
    platform: 'vk',
    title: 'Кабинет',
    reason: null,
    startedAt: base,
    images: 1,
    web: 1,
  };
  const split = { input: '0', output: '0', unknownInput: '0', unknownOutput: '0', attempts: '0' };
  const tokens = { ...split, input: '90', output: '20' };
  const model = { steps: '3', attempts: '3', errors: '0', tools: '2', tokens };
  const total = {
    requests: '1',
    images: '1',
    web: '1',
    quota: '0',
    queueFull: '0',
    flood: '0',
    expired: '0',
    interrupted: '0',
    waitingMs: 10,
    processingMs: 100,
    delivered: '1',
    partial: '0',
    unknown: '0',
    failed: '0',
    main: model,
    subagents: model,
    started: '0',
    finished: '0',
    tokens,
    background: split,
    initiative: split,
    initiativeDelivered: '0',
  };
  const periods: string[] = [];
  let outage = false;
  const fetcher: typeof fetch = async (path, init) => {
    if (path === '/api/access') return Response.json({ role: 'owner' });
    const q = JSON.parse(String(init?.body));
    if (q.operation === 'chats')
      return Response.json({ day: base, through: base + 60000, next: null, chats: [row] });
    if (q.operation === 'diagnostics') return Response.json({ delivered: null, latest: null });
    if (q.operation === 'report') {
      periods.push(q.period);
      if (outage) return Response.json({ error: 'unavailable' }, { status: 503 });
      return Response.json({
        period: q.period,
        granularity: q.period === 'today' ? 'hour' : q.period === 'year' ? 'month' : 'day',
        from: base,
        through: base + 60000,
        startedAt: base,
        requestsStartedAt: base,
        operationsStartedAt: base,
        total,
        points: [
          {
            at: base,
            requests: '1',
            images: '1',
            web: '1',
            waiting: '10',
            processing: '100',
            errors: '0',
            quota: '0',
            unknown: '0',
            partial: '0',
            tokens: '110',
            incomplete: false,
          },
        ],
        operations: [],
        split: {
          startedAt: base,
          image: split,
          web: split,
          both: tokens,
          generator: { ...split, input: '8', unknownOutput: '1', attempts: '1' },
        },
      });
    }
    return Response.json({ error: 'invalid_request' }, { status: 400 });
  };
  const client = createCabinetClient(new URL('http://localhost'), vi.fn(), vi.fn(), fetcher);
  const element = document.createElement('div'),
    root = createRoot(element);
  const click = async (name: string) =>
    act(async () => {
      const button = Array.from(element.querySelectorAll('button')).find(
        (b) => b.textContent === name || b.getAttribute('aria-label') === name,
      );
      expect(button).toBeDefined();
      button!.click();
    });
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    await click('С картинками за сегодня · Кабинет');
    expect(element.textContent).toContain('Среднее ожидание');
    expect(element.querySelector('[aria-label="Ограничения статистики"]')).toBeNull();
    await click('Неделя');
    expect(periods.at(-1)).toBe('week');
    await click('Расход токенов');
    const warnings = element.querySelectorAll('[aria-label="Ограничения статистики"]');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.textContent).toContain('не записан расход входных или выходных токенов');
    expect(element.querySelector('button[aria-pressed=true]')?.textContent).toBeTruthy();
    const generator = element.querySelector('table[aria-label="Попытки внешнего генератора"]')!;
    expect([...generator.querySelectorAll('th')].map((cell) => cell.textContent)).toEqual([
      'Попытки',
      'Вход',
      'Выход',
    ]);
    expect([...generator.querySelectorAll('td')].map((cell) => cell.textContent)).toEqual([
      '1',
      '8',
      'Нет данных',
    ]);
    expect(element.textContent).toContain('110');
    outage = true;
    await click('Год');
    expect(element.textContent).toContain('Не удалось загрузить отчёт о расходе токенов');
    outage = false;
    await click('Повторить');
    expect(element.textContent).toContain('Внешний генератор');
    expect(periods.at(-1)).toBe('year');
  } finally {
    await act(async () => root.unmount());
  }
});

test('переход на сервер из VK Hosting использует фрагмент один раз и сразу очищает адрес', async () => {
  const launch = '?vk_app_id=42&vk_ref=%D1%82+%2B&sign=test';
  const url = new URL('https://cabinet.example/mini');
  url.hash = new URLSearchParams({ vk_launch: launch }).toString();
  const replace = vi.fn();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ token: 'scoped' }))
    .mockResolvedValueOnce(Response.json({ role: 'local' }));
  const client = createCabinetClient(url, replace, vi.fn(), fetcher);
  expect(replace).toHaveBeenCalledWith('/mini');
  expect(fetcher).not.toHaveBeenCalled();
  expect(await client.load()).toBe('local');
  expect(await client.load()).toBe('local');
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[0]![0]).toBe('/api/auth/mini');
  expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({ launch });
  expect(fetcher.mock.calls[1]![1]?.credentials).toBe('omit');
});

test.each([false, true])('отклонение запроса при смене сессии, выход %s', async (signedIn) => {
  const session = vi.fn(async () => {
    throw Error('SECRET');
  });
  const client = createCabinetClient(new URL('http://localhost/'), vi.fn(), vi.fn(), async () =>
    Response.json({ chats: [], next: null }),
  );
  const host = document.createElement('div'),
    root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <Cabinet
          client={{
            ...client,
            load: async () => (signedIn ? 'local' : 'signin'),
            signIn: session,
            logout: session,
          }}
        />,
      );
    });
    const button = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === (signedIn ? 'Выйти' : 'Войти через VK ID'),
    )!;
    await act(async () => button.click());
    expect(session).toHaveBeenCalledOnce();
    expect(host.textContent).toContain(
      signedIn ? 'Не удалось завершить сессию' : 'Не удалось соединиться',
    );
    expect(host.textContent).not.toContain('SECRET');
    expect(button.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
  }
});

test.each([true, false])(
  'выход не отменяется старой проверкой доступа, Mini Apps %s',
  async (mini) => {
    for (const failed of [false, true]) {
      const delayed = Promise.withResolvers<Response>();
      let reads = 0;
      const fetcher: typeof fetch = async (path) => {
        if (path === '/api/auth/mini') return Response.json({ token: 'fixture' });
        if (path === '/api/access')
          return ++reads === 1 ? Response.json({ role: 'owner' }) : delayed.promise;
        if (path === '/api/logout') return new Response(null, { status: 204 });
        return new Promise<Response>(() => {});
      };
      const client = createCabinetClient(
        new URL('http://localhost/' + (mini ? 'mini?vk_app_id=42&sign=fixture' : '')),
        vi.fn(),
        vi.fn(),
        fetcher,
      );
      const host = document.createElement('div'),
        root = createRoot(host);
      const logout = () =>
        Array.from(host.querySelectorAll('button')).find(
          (button) => button.textContent === 'Выйти',
        );
      try {
        await act(async () => root.render(<Cabinet client={client} />));
        expect(logout()).toBeDefined();
        await act(async () => {
          window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
        });
        expect(reads).toBe(2);
        await act(async () => logout()!.click());
        await act(async () => {
          if (failed) delayed.reject(new Error('устаревший ответ'));
          else delayed.resolve(Response.json({ role: 'owner' }));
        });
        expect(logout()).toBeUndefined();
        expect(host.textContent).toContain(mini ? 'снова откройте' : 'Войти через VK ID');
        expect(host.textContent).not.toContain('Не удалось соединиться');
      } finally {
        await act(async () => root.unmount());
      }
    }
  },
);

test('повторное восстановление вкладки оставляет только свежую роль', async () => {
  const late = Promise.withResolvers<Response>();
  let n = 0;
  const fetcher: typeof fetch = async (path) => {
    if (path === '/api/access')
      return ++n === 2 ? late.promise : Response.json({ role: n === 1 ? 'owner' : 'local' });
    return new Promise<Response>(() => {});
  };
  const client = createCabinetClient(new URL('http://localhost/'), vi.fn(), vi.fn(), fetcher);
  const host = document.createElement('div'),
    root = createRoot(host);
  try {
    await act(async () => root.render(<Cabinet client={client} />));
    for (let i = 0; i < 2; i++)
      await act(async () => {
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
      });
    expect(n).toBe(3);
    await act(async () => late.resolve(Response.json({ role: 'owner' })));
    expect(host.textContent).not.toContain('Мои локальные права');
    expect(host.textContent).toContain('Выйти');
  } finally {
    await act(async () => root.unmount());
  }
});

test.each([true, false])(
  'повтор входа в Mini Apps после сбоя, токен уже получен %s',
  async (received) => {
    let launches = 0,
      checks = 0;
    const client = createCabinetClient(
      new URL('https://example.test/mini?sign=fixture'),
      vi.fn(),
      vi.fn(),
      async (path) => {
        if (path === '/api/auth/mini') {
          launches++;
          if (!received && launches === 1)
            return Response.json({ error: 'unavailable' }, { status: 503 });
          return Response.json({ token: 'test' });
        }
        if (path === '/api/access') {
          checks++;
          if (received && checks === 1)
            return Response.json({ error: 'unavailable' }, { status: 503 });
          return Response.json({ role: 'owner' });
        }
        return new Promise<Response>(() => {});
      },
    );
    const host = document.createElement('div'),
      root = createRoot(host);
    try {
      await act(async () => root.render(<Cabinet client={client} />));
      await act(async () =>
        [...host.querySelectorAll('button')]
          .find((b) => b.textContent === 'Повторить вход')!
          .click(),
      );
      expect(launches).toBe(received ? 1 : 2);
      expect(checks).toBe(received ? 2 : 1);
      expect(host.textContent).toContain('Выйти');
    } finally {
      act(() => root.unmount());
    }
  },
);
