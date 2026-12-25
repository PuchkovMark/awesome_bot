// @vitest-environment jsdom
import { controls } from './control-fixture';
import { ChatControls } from '../src/chats/controls/ChatControls';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { test, expect, vi } from 'vitest';
import { MyReminders } from '../src/chats/MyReminders';
import { createCabinetClient } from '../src/shared/api';
import type { CabinetQuery, CabinetTarget } from '../../src/contracts/cabinet-bot';
import { GroupReminder } from '../src/chats/controls/GroupReminder';

test('счётчик поручения учитывает эмодзи, смена пояса требует сверки и сохраняет новую правку', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  const save = vi.fn();
  const data = {
    token: 'a'.repeat(43),
    mode: 'normal',
    timezone: 'Europe/Moscow',
    drafts: [],
  } as const;
  function render(timezone: string) {
    act(() => root.render(<GroupReminder data={{ ...data, drafts: [], timezone }} save={save} />));
  }
  function enter(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(
        field,
        value,
      );
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  try {
    render(data.timezone);
    const field = node.querySelector('textarea')!;
    const when = node.querySelector('input')!;
    const submit = node.querySelector('button')!;
    const text = '🌲'.repeat(500);
    enter(field, text + 'я');
    enter(when, '2032-06-01T11:00');
    expect(node.textContent).toContain('501 / 500');
    expect(submit.disabled).toBe(true);
    enter(field, ' ' + text + ' ');
    expect(submit.disabled).toBe(false);
    enter(when, '2001-01-01T00:00');
    expect(submit.disabled).toBe(true);
    enter(when, '2032-06-01T11:00');
    render('UTC');
    expect(submit.disabled).toBe(true);
    act(() => node.querySelector('button')!.click());
    act(() => submit.click());
    expect(save.mock.calls[0]?.[0].text).toBe(text);
    enter(field, 'Другая встреча');
    act(() => {
      save.mock.calls[0]![3]();
    });
    expect(field.value).toBe('Другая встреча');
  } finally {
    act(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});

test('личное расписание, отказ от отмены и повторная сверка после потери ответа', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const requests: CabinetQuery[] = [];
  const item = {
    kind: 'private',
    chatId: 'vk:11',
    generation: 1,
    id: 5,
    title: null,
    author: 'vk:11',
    name: null,
    mine: true,
    text: 'Взять документы',
    dueAt: Date.UTC(2032, 6, 25, 7),
    timezone: 'Europe/Moscow',
    expiresAt: null,
    state: 'pending',
    version: 'a'.repeat(43),
  };
  const client = createCabinetClient(
    new URL('https://localhost'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const q = JSON.parse(String(init?.body)) as CabinetQuery;
      requests.push(q);
      if (q.operation === 'watch')
        return Response.json({
          topic: 'mine',
          guard: 'g'.repeat(43),
          cursor: 'x'.repeat(43),
          changes: { settings: 's'.repeat(43) },
        });
      if (q.operation === 'my_reminders') return Response.json({ items: [item] });
      if (q.operation === 'local_prepare')
        return Response.json({ result: 'prepared', proof: 'a'.repeat(32) });
      if (q.operation === 'local_change') {
        Object.assign(item, { text: null, state: 'cancelled' });
        throw Error('обрыв');
      }
      if (q.operation === 'local_receipt') return Response.json({ result: 'done', proof: null });
      throw Error('Неожиданный запрос');
    },
  );
  const click = (selector: string, label: string) =>
    act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>(selector)]
        .find((b) => b.textContent === label)!
        .click(),
    );
  try {
    await act(async () =>
      root.render(<MyReminders client={client} view="local" denied={vi.fn()} />),
    );
    expect(requests.filter((q) => q.operation === 'my_reminders')).toHaveLength(1);
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    await act(async () => window.dispatchEvent(new Event('pageshow')));
    expect(requests.filter((q) => q.operation === 'my_reminders')).toHaveLength(1);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Обновить расписание"]')!.click(),
    );
    expect(requests.filter((q) => q.operation === 'my_reminders')).toHaveLength(2);
    expect(host.textContent).toContain('Взять документы');
    expect(host.textContent).toContain('10:00');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const cancel = host.querySelector<HTMLButtonElement>('.scheduled-item button')!;
    await act(async () => {
      cancel.focus();
      cancel.click();
      // Chrome снимает фокус при блокировке fieldset на время подготовки.
      cancel.blur();
    });
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(document.querySelector('[role=dialog]')?.textContent).toContain('В личные сообщения');
    await click('[role=dialog] button', 'Оставить напоминание');
    await act(() => vi.advanceTimersByTimeAsync(350));
    expect(document.activeElement).toBe(cancel);
    expect(requests.filter((q) => q.operation === 'local_change')).toHaveLength(0);
    await click('li button', 'Отменить отправку');
    await click('[role=dialog] button', 'Отменить отправку');
    await click('button', 'Сверить отмену');
    expect(requests.filter((q) => q.operation === 'local_change')).toHaveLength(1);
    expect(host.textContent).not.toContain('Взять документы');
    expect(host.textContent).toContain('Нет запланированных отправок');
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    host.remove();
    sessionStorage.clear();
    vi.unstubAllGlobals();
  }
});

const chat = { chatId: 'vk:2000000001', generation: 1, title: 'Музыка' } as const;

function schedule(reply: (query: CabinetQuery) => Response | undefined) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (media: string) =>
    Object.assign(new EventTarget(), { media, matches: false }),
  );
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const requests: CabinetQuery[] = [];
  const denied = vi.fn();
  const client = createCabinetClient(
    new URL('https://localhost'),
    vi.fn(),
    vi.fn(),
    async (_, init) => {
      const q = JSON.parse(String(init?.body)) as CabinetQuery;
      requests.push(q);
      if (q.operation === 'local_controls') return Response.json(controls);
      if (q.operation === 'watch')
        return Response.json({
          topic: 'mine',
          guard: 'g'.repeat(43),
          cursor: 'x'.repeat(43),
          changes: { settings: 's'.repeat(43) },
        });
      if (q.operation === 'local_prepare')
        return Response.json({ result: 'prepared', proof: 'a'.repeat(32) });
      if (q.operation === 'local_change') return new Response(null, { status: 503 });
      return reply(q) ?? Response.json({ items: [] });
    },
  );
  const open = (where: 'group' | 'mine') =>
    act(async () =>
      root.render(
        where === 'group' ? (
          <ChatControls
            client={client}
            view="local"
            chat={chat}
            section="reminders"
            denied={denied}
          />
        ) : (
          <MyReminders client={client} view="local" denied={denied} />
        ),
      ),
    );
  const click = (label: string, selector = 'button') =>
    act(async () => {
      const button = [...document.querySelectorAll<HTMLButtonElement>(selector)].find(
        (b) => b.textContent === label,
      );
      expect(button, label).toBeDefined();
      button!.click();
    });
  function dispose() {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  }
  return { requests, host, open, click, denied, dispose };
}

test.each(['повтор', 'изменение', 'без правок', 'возврат текста', 'новая форма', 'отказ в правах'])(
  'сверка назначения через расписание · %s',
  async (scenario) => {
    const { host, open, click, denied, dispose, requests } = schedule((q) =>
      q.operation === 'local_receipt'
        ? scenario === 'отказ в правах'
          ? Response.json({ error: 'forbidden' }, { status: 403 })
          : Response.json({ result: 'done', proof: null })
        : undefined,
    );
    function enter(selector: string, value: string) {
      const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
      act(() => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(
          field,
          value,
        );
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    try {
      await open('group');
      await click('Назначить всем');
      enter('textarea', 'Урок');
      enter('input[type=datetime-local]', '2032-06-01T11:00');
      await click('Назначить напоминание');
      await click('Назначить', '[role=dialog] button');
      if (scenario === 'новая форма') {
        await click('Сбросить ввод');
        await click('Назначить всем');
      }
      if (scenario !== 'без правок') {
        enter('textarea', 'Выставка');
        if (scenario === 'возврат текста') enter('textarea', 'Урок');
        else enter('input[type=datetime-local]', '2032-06-02T13:00');
      }
      if (scenario === 'повтор') {
        await click('Назначить напоминание');
        const alerts = [...host.querySelectorAll('[role=status]')];
        expect(alerts).toHaveLength(1);
        expect(alerts[0]?.textContent).toContain('Сначала сверьте предыдущее назначение.');
        expect(alerts[0]?.querySelector('button')?.textContent).toBe('Сверить результат');
      }
      await click('Сверить результат');
      const commands = requests.filter((q) => 'requestId' in q);
      expect(commands.map((q) => q.operation)).toEqual([
        'local_prepare',
        'local_change',
        'local_receipt',
      ]);
      expect(new Set(commands.map((q) => q.requestId)).size).toBe(1);
      if (scenario === 'отказ в правах') {
        expect(denied).toHaveBeenCalledOnce();
      } else if (scenario === 'без правок') {
        expect(host.querySelector('textarea')).toBeNull();
      } else {
        expect(host.querySelector('textarea')?.value).toBe(
          scenario === 'возврат текста' ? 'Урок' : 'Выставка',
        );
        expect(host.querySelector<HTMLInputElement>('input[type=datetime-local]')?.value).toBe(
          scenario === 'возврат текста' ? '2032-06-01T11:00' : '2032-06-02T13:00',
        );
        if (scenario !== 'новая форма')
          expect(host.textContent).toContain(
            'Предыдущее напоминание назначено. Новые правки не отправлены.',
          );
        await click('Назначить напоминание');
        await click('Отмена', '[role=dialog] button');
        expect(requests.filter((q) => q.operation === 'local_change')).toHaveLength(1);
      }
    } finally {
      dispose();
    }
  },
);

const meeting = {
  ...chat,
  kind: 'group',
  id: 5,
  author: 'vk:11',
  name: null,
  mine: true,
  text: 'Концерт',
  dueAt: Date.UTC(2032, 6, 25, 7),
  timezone: 'Europe/Moscow',
  expiresAt: null,
  state: 'pending',
  version: 'a'.repeat(43),
};

test.each(['group', 'mine'] as const)(
  'отмена из %s доступна в обоих расписаниях с тем же номером',
  async (first) => {
    let done = false;
    const other = first === 'group' ? 'mine' : 'group';
    const { open, host, click, requests, dispose } = schedule((q) => {
      if (q.operation === 'local_receipt') {
        done = true;
        return Response.json({ result: 'done', proof: null });
      }
      return Response.json({ items: done ? [] : [meeting, { ...meeting, id: 6 }] });
    });
    try {
      if (first === 'mine') vi.stubGlobal('sessionStorage', undefined);
      await open(first);
      await click('Отменить отправку', 'li button');
      await click('Отменить отправку', '[role=dialog] button');
      await open(other);
      const [item, neighbor] = host.querySelectorAll('li');
      expect(item?.textContent).toContain('Отмена не подтверждена');
      expect(item?.textContent).not.toContain('Отменить отправку');
      expect(neighbor?.querySelector('button')?.disabled).toBe(false);
      await open(first);
      await open(other);
      await click('Сверить отмену', 'li button');
      expect(host.textContent).toContain('Нет запланированных отправок');
      await open(first);
      expect(host.textContent).not.toContain('Сверить отмену');
      const commands = requests.filter((q) => 'requestId' in q);
      expect(commands.map((q) => q.operation)).toEqual([
        'local_prepare',
        'local_change',
        'local_receipt',
      ]);
      expect(new Set(commands.map((q) => q.requestId)).size).toBe(1);
    } finally {
      dispose();
    }
  },
);

test('старые отмены двух списков различаются по цели и номеру запроса', async () => {
  const { open, host, click, dispose } = schedule((q) =>
    q.operation === 'local_receipt'
      ? Response.json({ result: 'done', proof: null })
      : Response.json({
          items:
            q.operation === 'my_reminders'
              ? [meeting, { ...meeting, kind: 'private', chatId: 'vk:11' }]
              : [],
        }),
  );
  const key = 'control/' + chat.chatId + '/1/reminders/';
  const mine = 'control/mine/mine/';
  const seed = (prefix: string, letter: string, target: CabinetTarget = chat) => {
    const requestId = letter.repeat(32);
    sessionStorage.setItem(
      prefix + requestId,
      JSON.stringify({
        chatId: target.chatId,
        generation: target.generation,
        kind: 'cancelReminder',
        requestId,
        subject: 'group/5',
      }),
    );
  };
  try {
    seed(key, 'a');
    seed(mine, 'a');
    seed(key, 'b');
    seed('owner-' + key, 'c');
    seed(key.replace('/1/', '/2/'), 'd', { ...chat, generation: 2 });
    seed(key.replace(chat.chatId, 'vk:2000000002'), 'e', { ...chat, chatId: 'vk:2000000002' });
    await open('mine');
    expect(host.querySelectorAll('li:first-child button')).toHaveLength(2);
    const labels = [...host.querySelectorAll('li:first-child button')].map((b) =>
      b.getAttribute('aria-label'),
    );
    expect(new Set(labels).size).toBe(2);
    expect(labels.join(' ')).not.toMatch(/aaaaaa|bbbbbb/u);
    expect(host.querySelector('li:last-child button')?.textContent).toBe('Отменить отправку');
    await click('Сверить отмену', 'li button');
    await open('group');
    expect(host.textContent).toContain('Сверить отмену');
    await click('Сверить отмену');
    expect(sessionStorage.length).toBe(3);
    await open('mine');
    expect(host.textContent).not.toContain('Сверить отмену');
  } finally {
    dispose();
  }
});

test.each([5, 7])('две отмены вне фильтра, сначала сверяется №%i', async (first) => {
  const pending = new Set([5, 7]);
  const sent = new Map<string, number>();
  const { open, click, host, requests, dispose } = schedule((q) => {
    if (q.operation === 'local_receipt') {
      pending.delete(sent.get(q.requestId)!);
      return Response.json({ result: 'done', proof: null });
    }
    return Response.json({
      items: [...pending].map((id) => ({ ...meeting, id, text: 'Встреча ' + id })),
    });
  });
  const change = (value: string) =>
    act(async () => {
      const field = host.querySelector<HTMLInputElement>('.MuiSelect-nativeInput')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
  const labels = () =>
    [...host.querySelectorAll('button')]
      .filter((node) => node.textContent === 'Сверить отмену')
      .map((node) => node.getAttribute('aria-label'));
  const check = (id: number) =>
    act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          'button[aria-label*="отмену напоминания всем №' + id + '"]',
        )!
        .click(),
    );
  try {
    if (first === 7) vi.stubGlobal('sessionStorage', undefined);
    await open('group');
    for (const id of pending) {
      await click('Отменить отправку', 'li button');
      await click('Отменить отправку', '[role=dialog] button');
      const q = requests.findLast((r) => r.operation === 'local_change');
      if (q?.operation !== 'local_change') throw Error('Не было отмены');
      expect(q.action).toMatchObject({ kind: 'cancelReminder', id });
      sent.set(q.requestId, id);
    }
    const both = labels();
    expect(both).toHaveLength(2);
    await change('past');
    expect(host.textContent).not.toMatch(/Встреча|подтвержденаНе/u);
    for (const id of pending) {
      expect(host.textContent).toContain('Напоминание всем №' + id);
      expect(labels()).toContainEqual(
        expect.stringContaining('Сверить отмену напоминания всем №' + id),
      );
    }
    expect(new Set(labels())).toEqual(new Set(both));
    await change('all');
    expect(labels()).toEqual(both);
    await open('mine');
    await change('past');
    expect(new Set(labels())).toEqual(new Set(both));
    await check(first);
    const second = 12 - first;
    expect(labels()).toEqual([both[first === 5 ? 1 : 0]]);
    await open('group');
    await change('all');
    await check(second);
    expect(labels()).toEqual([]);
    expect(requests.filter((q) => q.operation === 'local_change')).toHaveLength(2);
    expect(
      requests.flatMap((q) => (q.operation === 'local_receipt' ? [sent.get(q.requestId)] : [])),
    ).toEqual([first, second]);
  } finally {
    dispose();
  }
});

test('сверка без строки не раскрывает текст, отличает назначение и беседу', async () => {
  const { open, host, dispose } = schedule(() => Response.json({ items: [] }));
  try {
    for (const [index, subject] of ['group/5', 'group/5', 'private/5', 'reply/5'].entries()) {
      const requestId = String(index).repeat(32);
      const chatId = subject === 'private/5' ? 'vk:11' : 'vk:' + (2000000001 + index);
      sessionStorage.setItem(
        'control/mine/mine/' + requestId,
        JSON.stringify({ kind: 'cancelReminder', requestId, chatId, generation: 1, subject }),
      );
    }
    await open('mine');
    const labels = [...host.querySelectorAll('button')]
      .filter((b) => b.textContent === 'Сверить отмену')
      .map((b) => b.getAttribute('aria-label'));
    expect(new Set(labels).size).toBe(4);
    expect(host.textContent).toContain('Личное напоминание №5');
    expect(host.textContent).toContain('Ответ вам №5');
    expect(host.textContent).not.toMatch(/vk:|\d{16}|Концерт|Музыка/u);
    expect(labels.join(' ')).not.toMatch(/vk:|\d{16}/u);
  } finally {
    dispose();
  }
});
