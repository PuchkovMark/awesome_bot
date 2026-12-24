// @vitest-environment jsdom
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
    );
    return (
      <button
        disabled={cmd.busy}
        onClick={
          cmd.pending
            ? cmd.check
            : () =>
                cmd.save('a'.repeat(43))(
                  { kind: 'mode', mode: 'silent' },
                  undefined,
                  undefined,
                  success,
                )
        }
      >
        {cmd.pending ? 'Сверить' : 'Сохранить'}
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
    );
    return (
      <>
        <button onClick={cmd.check}>{cmd.notice?.target?.id ?? cmd.pending}</button>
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
