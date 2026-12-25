// @vitest-environment jsdom
import { controls } from './control-fixture';
import { ChatControls } from '../src/chats/controls/ChatControls';
import type { CabinetQuery } from '../../src/contracts/cabinet-bot';
import { controlReceipts, clearControlReceipts } from '../src/chats/controls/control-receipts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { test, expect, vi } from 'vitest';
import { useControlCommand } from '../src/chats/controls/useControlCommand';
import { createCabinetClient } from '../src/shared/api';

test('сверка потерянного ответа завершает форму один раз без повторной отправки', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const node = document.createElement('div');
  const root = createRoot(node);
  const calls: string[] = [];
  const client = createCabinetClient(
    new URL('https://example.test'),
    vi.fn(),
    vi.fn(),
    async (_url, params) => {
      const q = JSON.parse(String(params?.body)) as { operation: string; requestId: string };
      calls.push(q.operation + ' ' + q.requestId);
      if (q.operation === 'local_change') throw Error('обрыв после записи');
      return Response.json({ result: 'done', proof: null });
    },
  );
  const success = vi.fn();
  function Form() {
    const cmd = useControlCommand(
      'local',
      { chatId: 'vk:2000000001', generation: 1 },
      client,
      vi.fn(),
      vi.fn(),
      'behavior',
    );
    return (
      <button
        disabled={cmd.busy}
        onClick={
          cmd.receipts[0]?.requestId
            ? () => cmd.check(cmd.receipts[0]!)
            : () =>
                cmd.save('a'.repeat(43))(
                  { kind: 'mode', mode: 'silent' },
                  undefined,
                  undefined,
                  success,
                )
        }
      >
        {cmd.receipts[0]?.requestId ? 'Сверить' : 'Сохранить'}
      </button>
    );
  }
  try {
    await act(async () => root.render(<Form />));
    const button = node.querySelector('button')!;
    await act(async () => button.click());
    expect(button.textContent).toBe('Сверить');
    expect(success).not.toHaveBeenCalled();
    await act(async () => {
      button.click();
      button.click();
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBe(calls[0]!.replace('local_change', 'local_receipt'));
    expect(success).toHaveBeenCalledOnce();
    expect(button.textContent).toBe('Сохранить');
  } finally {
    await act(async () => root.unmount());
    sessionStorage.clear();
    vi.unstubAllGlobals();
  }
});

test('после перезагрузки неизвестный исход сохраняет номер, успешная сверка возвращает только цель', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const node = document.createElement('div');
  const root = createRoot(node);
  const key = 'control/vk:2000000001/1';
  sessionStorage.setItem(key, 'q'.repeat(32));
  const replies = [
    { result: 'unknown', proof: null },
    { result: 'done', proof: null, target: { kind: 'poll', id: '42' } },
  ];
  const client = createCabinetClient(new URL('https://example.test'), vi.fn(), vi.fn(), async () =>
    Response.json(replies.shift()),
  );
  function Check() {
    const cmd = useControlCommand(
      'local',
      { chatId: 'vk:2000000001', generation: 1 },
      client,
      vi.fn(),
      vi.fn(),
      'behavior',
    );
    return (
      <>
        <button onClick={() => cmd.check(cmd.receipts[0]!)}>
          {cmd.notice?.target?.id ?? cmd.receipts[0]?.requestId}
        </button>
        <button onClick={cmd.dismiss}>Свернуть</button>
      </>
    );
  }
  try {
    await act(async () => root.render(<Check />));
    const button = node.querySelector('button')!;
    await act(async () => button.click());
    expect(button.textContent).toBe('q'.repeat(32));
    await act(async () => node.querySelectorAll('button')[1]!.click());
    expect(sessionStorage.getItem(key)).toBe('q'.repeat(32));
    expect(button.textContent).toBe('q'.repeat(32));
    await act(async () => button.click());
    expect(button.textContent).toBe('42');
    expect(sessionStorage.getItem(key)).toBeNull();
  } finally {
    await act(async () => root.unmount());
    sessionStorage.clear();
    vi.unstubAllGlobals();
  }
});

test.each([1, 2])(
  'неизвестная публикация не мешает снять мут тёзке и сверить оба опроса, начиная с №%i',
  async (first) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('matchMedia', (media: string) =>
      Object.assign(new EventTarget(), { media, matches: false }),
    );
    const node = document.createElement('div');
    document.body.append(node);
    const root = createRoot(node),
      calls: CabinetQuery[] = [];
    const chat = { chatId: 'vk:2000000001', generation: 1, title: 'Клуб' } as const;
    const client = createCabinetClient(
      new URL('https://example.test'),
      vi.fn(),
      vi.fn(),
      async (_, init) => {
        const q: CabinetQuery = JSON.parse(String(init?.body));
        calls.push(q);
        if (q.operation === 'local_controls')
          return Response.json({
            ...controls,
            pollMode: 'buttons',
            complete: true,
            moderation: true,
            people: [1000, 1003].map((id) => ({
              user: 'vk:' + id,
              role: 'member',
              bot: 'none',
              name: 'Анна Орлова',
              present: true,
              mutable: true,
              kickable: true,
              canAssign: true,
            })),
            restrictions: [
              {
                user: 'vk:1003',
                revision: 'm'.repeat(43),
                kind: 'mute',
                start: 1,
                until: null,
                outcome: 'confirmed',
              },
            ],
          });
        if (q.operation === 'local_prepare')
          return Response.json({ result: 'prepared', proof: 'p'.repeat(32) });
        const done =
          q.operation === 'local_change'
            ? q.action.kind === 'lift'
            : calls.filter((c) => c.operation === 'local_receipt').length > 1;
        return Response.json({ result: done ? 'done' : 'unknown', proof: null });
      },
    );
    const render = (section: 'polls' | 'rights') =>
      act(async () =>
        root.render(
          <ChatControls
            key={section}
            view="local"
            chat={chat}
            client={client}
            denied={vi.fn()}
            section={section}
          />,
        ),
      );
    const click = (text: string, scope: Element = node) =>
      act(async () => {
        const btn = Array.from(scope.querySelectorAll<HTMLElement>('button,[role="button"]')).find(
          (b) => b.textContent?.includes(text),
        );
        expect(btn, text).toBeDefined();
        btn!.click();
      });
    const input = (selector: string, value: string) =>
      act(async () => {
        const el = node.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    const dialog = () => document.querySelector('[role=dialog]')!;
    async function publish(title: string, number: number) {
      await click('Новый опрос');
      await input('input:not([aria-hidden])', title);
      await input('textarea', 'Раз\nДва');
      await click('Опубликовать опрос');
      expect(dialog().textContent).toContain('Публикация №' + number);
      expect(dialog().textContent).toContain(title);
      await click('Опубликовать', dialog());
      expect(node.querySelector('textarea')!.readOnly).toBe(true);
    }
    try {
      await render('polls');
      if (first === 2) vi.stubGlobal('sessionStorage', undefined);
      await publish('Первый вопрос', 1);
      await click('Сверить публикацию №1');
      await click('Свернуть');
      expect(node.textContent).toContain('Публикация №1 не подтверждена');
      await render('rights');
      await input('input', 'Анна');
      await click('vk:1003');
      await click('Снять мут');
      expect(dialog().textContent).toContain('vk:1003');
      await click('Отмена', dialog());
      await click('Снять мут');
      await click('Снять мут', dialog());
      await render('polls');
      await publish('Второй вопрос', 2);
      if (first === 1)
        expect(JSON.stringify(sessionStorage)).not.toMatch(/вопрос|Орлова|pppppp|Раз|Два/u);
      expect(
        [...node.querySelectorAll('button')]
          .map((b) => b.textContent)
          .filter((t) => t?.startsWith('Сверить')),
      ).toEqual(['Сверить публикацию №1', 'Сверить публикацию №2']);
      await click('Закрыть форму');
      await click('Новый опрос');
      await input('input:not([aria-hidden])', 'Новый текст');
      await click('Сверить публикацию №' + first);
      expect(node.textContent).toContain('Публикация №' + first + ' подтверждена');
      expect(node.textContent).toContain('Сверить публикацию №' + (3 - first));
      expect(node.querySelector<HTMLInputElement>('input:not([aria-hidden])')!.value).toBe(
        'Новый текст',
      );
      await render('rights');
      await render('polls');
      await click('Сверить публикацию №' + (3 - first));
      expect(node.textContent).not.toContain('Сверить публикацию');
      const writes = calls.flatMap((c) => (c.operation === 'local_change' ? [c] : []));
      expect(writes.map((c) => c.action.kind)).toEqual(['poll', 'lift', 'poll']);
      expect(writes[1]?.action).toMatchObject({ user: 'vk:1003' });
      expect(calls.flatMap((c) => (c.operation === 'local_receipt' ? [c.requestId] : []))).toEqual([
        writes[0]!.requestId,
        writes[first === 1 ? 0 : 2]!.requestId,
        writes[first === 1 ? 2 : 0]!.requestId,
      ]);
    } finally {
      await act(async () => root.unmount());
      node.remove();
      clearControlReceipts();
      vi.unstubAllGlobals();
    }
  },
);

test('выход забывает только квитанции управления, разные поколения и режимы не смешиваются', () => {
  const chat = { chatId: 'vk:2000000001', generation: 2 } as const;
  const store = controlReceipts('owner', chat, 'polls');
  const row = { ...chat, kind: 'poll', subject: 'f', requestId: 'r'.repeat(32) } as const;
  sessionStorage.setItem('theme', 'dark');
  store.write(row, false);
  expect(store.read()).toEqual([{ ...row, publication: 'А' }]);
  expect(controlReceipts('local', chat, 'polls').read()).toEqual([]);
  expect(controlReceipts('owner', { ...chat, generation: 3 }, 'polls').read()).toEqual([]);
  clearControlReceipts();
  expect(store.read()).toEqual([]);
  expect(sessionStorage.getItem('theme')).toBe('dark');
  sessionStorage.clear();
});

test('прежние опросы получают постоянные буквы, новый номер не зависит от их сверки', () => {
  const chat = { chatId: 'vk:2000000001', generation: 1 } as const;
  const store = controlReceipts('local', chat, 'polls');
  try {
    for (const id of ['a', 'b'])
      store.write({ ...chat, kind: 'poll', subject: id, requestId: id.repeat(32) }, false);
    const old = store.read();
    expect(old.map((row) => row.publication)).toEqual(['А', 'Б']);
    for (const row of old) store.write(row, false);
    store.write(old[0]!, true);
    expect(store.read()[0]?.publication).toBe('Б');
    expect(store.nextPublication()).toBe(1);
  } finally {
    clearControlReceipts();
  }
});

const settings = [
  {
    section: 'welcome',
    selector: 'textarea:not([aria-hidden])',
    save: 'Сохранить приветствие',
    sent: 'Привет!',
    next: 'Добрый день!',
  },
  {
    section: 'welcome',
    selector: '.question-line input',
    save: 'Сохранить вопросы',
    sent: 'Ваш город?',
    next: 'Ваше хобби?',
  },
  {
    section: 'behavior',
    selector: 'input[type=time]',
    save: 'Сохранить интервал',
    sent: '21:00',
    next: '22:30',
  },
] as const;

test.each(settings)(
  '$save — сверка сохраняет только отправленную редакцию',
  async ({ section, selector, save, sent, next }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const node = document.body.appendChild(document.createElement('div'));
    const root = createRoot(node);
    const calls: CabinetQuery[] = [];
    let receipt = Promise.withResolvers<Response>();
    const chat = { chatId: 'vk:2000000001', generation: 1, title: 'Клуб' } as const;
    const client = createCabinetClient(
      new URL('https://example.test'),
      vi.fn(),
      vi.fn(),
      async (_, init) => {
        const q: CabinetQuery = JSON.parse(String(init?.body));
        if (q.operation === 'local_controls')
          return Response.json({
            ...controls,
            questions: ['Имя?', 'Возраст?'],
            token: (calls.length ? 'b' : 'a').repeat(43),
          });
        calls.push(q);
        if (q.operation === 'local_receipt') return receipt.promise;
        throw Error('ответ не дошёл');
      },
    );
    const field = () => node.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    const enter = (value: string) =>
      act(() => {
        const input = field();
        const prototype =
          input instanceof HTMLInputElement
            ? HTMLInputElement.prototype
            : HTMLTextAreaElement.prototype;
        Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    const click = (name: string) =>
      act(async () =>
        [...node.querySelectorAll('button')].find((b) => b.textContent === name)!.click(),
      );
    try {
      for (const scenario of ['без правок', 'правка', 'повтор', 'возврат']) {
        receipt = Promise.withResolvers<Response>();
        calls.length = 0;
        await act(async () =>
          root.render(
            <ChatControls
              key={scenario}
              view="local"
              section={section}
              chat={chat}
              client={client}
              denied={vi.fn()}
            />,
          ),
        );
        enter(sent);
        await click(save);
        const edited = scenario !== 'без правок';
        if (edited) enter(next);
        if (scenario === 'повтор') await click(save);
        if (scenario === 'возврат') enter(sent);
        await click('Сверить результат');
        const expected = scenario === 'возврат' || !edited ? sent : next;
        expect(field().value).toBe(expected);
        await act(async () => receipt.resolve(Response.json({ result: 'done', proof: null })));
        expect(calls.map((q) => q.operation)).toEqual(['local_change', 'local_receipt']);
        expect(calls[1]).toMatchObject({ requestId: expect.any(String) });
        expect(new Set(calls.map((q) => ('requestId' in q ? q.requestId : null))).size).toBe(1);
        expect(!!node.querySelector('[data-unsaved=true]')).toBe(edited);
        if (edited) {
          expect(field().value).toBe(expected);
          expect(node.textContent).toContain('Новые правки не отправлены');
        }
      }
    } finally {
      await act(async () => root.unmount());
      node.remove();
      clearControlReceipts();
      vi.unstubAllGlobals();
    }
  },
);

test.each([1, 2, 'А'] as const)(
  'сверка называет публикацию до ответа и после отказа · %s',
  async (first) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const chat = { chatId: 'vk:2000000007', generation: 1, title: 'Клуб' } as const;
    const store = controlReceipts('local', chat, 'polls');
    const letters = first === 'А';
    for (const index of [1, 2]) {
      store.write(
        {
          chatId: chat.chatId,
          generation: chat.generation,
          requestId: String(index).repeat(32),
          subject: 'form' + index,
          kind: 'poll',
          ...(!letters && { publication: index }),
        },
        false,
      );
    }
    const [label, other]: [string, string] = letters
      ? ['«А»', '«Б»']
      : ['№' + first, '№' + (3 - first)];
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const replies = vi.fn<() => Promise<Response>>();
    const requests: string[] = [];
    const client = createCabinetClient(
      new URL(location.href),
      vi.fn(),
      vi.fn(),
      async (_, init) => {
        const q: CabinetQuery = JSON.parse(String(init?.body));
        if (q.operation === 'local_controls') return Response.json(controls);
        if (q.operation !== 'local_receipt') throw Error('Лишняя команда');
        requests.push(q.requestId);
        return replies();
      },
    );
    const checkButton = (name: string) =>
      [...host.querySelectorAll('button')].find(
        (b) => b.textContent === 'Сверить публикацию ' + name,
      );
    const wait = Promise.withResolvers<Response>();
    replies
      .mockReturnValueOnce(wait.promise)
      .mockResolvedValueOnce(Response.json({ result: 'working', proof: null }))
      .mockResolvedValueOnce(Response.json({ result: 'rejected', proof: null }))
      .mockResolvedValueOnce(Response.json({ result: 'done', proof: null }));
    try {
      await act(async () =>
        root.render(
          <ChatControls
            view="local"
            chat={chat}
            client={client}
            section="polls"
            denied={vi.fn()}
          />,
        ),
      );
      const check = () => act(async () => checkButton(label)!.click());
      await check();
      const status = checkButton(label)?.closest('[role=status]');
      expect(status?.textContent).toContain('Проверяем публикацию ' + label + '…');
      expect(checkButton(other)?.disabled).toBe(true);
      await act(async () => wait.resolve(new Response(null, { status: 503 })));
      expect(status?.textContent).toContain('Не удалось получить ответ');
      expect(status?.textContent).toContain(label);
      await check();
      expect(status?.textContent).toContain('Запрос ещё выполняется');
      await check();
      expect(host.textContent).toContain('VK отклонил публикацию ' + label);
      expect(checkButton(label)).toBeUndefined();
      await act(async () => checkButton(other)!.click());
      expect(host.textContent).toContain('Публикация ' + other + ' подтверждена');
      expect(store.read()).toEqual([]);
      const id = first === 2 ? '2' : '1';
      expect(requests).toEqual(
        [id, id, id, first === 2 ? '1' : '2'].map((value) => value.repeat(32)),
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
      clearControlReceipts();
      vi.unstubAllGlobals();
    }
  },
);
