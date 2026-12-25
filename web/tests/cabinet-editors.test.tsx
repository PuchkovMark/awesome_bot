// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { Questions } from '../src/chats/controls/Questions';

test('длинная анкета позволяет перейти к ошибке, сохранить свой вариант после конфликта и сменить порядок', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const node = document.body.appendChild(document.createElement('div'));
  const root = createRoot(node);
  const save = vi.fn();
  const questions = Array.from({ length: 12 }, (_, i) => 'Вопрос ' + (i + 1));
  const render = (token: string) =>
    act(async () => root.render(<Questions data={{ token, questions }} save={save} />));
  const button = (label: string) =>
    [...node.querySelectorAll('button')].find((b) => b.textContent === label)!;
  function enter(value: string, input = node.querySelector('input')!) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  try {
    await render('one');
    act(() => button('Добавить вопрос').click());
    const added = node.querySelectorAll('input')[12]!;
    act(() => button('Заполнить вопрос 13').click());
    expect(document.activeElement).toBe(added);
    expect(added.labels?.[0]?.textContent).toBe('Вопрос 13');
    enter('Что вам интересно?', added);
    expect(document.activeElement).toBe(added);
    expect(button('Сохранить вопросы').disabled).toBe(false);
    expect(save).not.toHaveBeenCalled();
    enter('');
    act(() => button('Заполнить вопрос 1').click());
    expect(document.activeElement).toBe(node.querySelector('input'));
    expect(button('Сохранить вопросы').disabled).toBe(true);
    enter('я'.repeat(2100));
    expect(button('Сохранить вопросы').disabled).toBe(true);
    enter('Как вас зовут?');
    await render('two');
    expect(button('Сохранить вопросы').disabled).toBe(true);
    act(() => button('Сравнил, оставить черновик').click());
    act(() =>
      node.querySelector<HTMLButtonElement>('button[aria-label="Опустить вопрос 1"]')!.click(),
    );
    act(() => button('Удалить').click());
    act(() => button('Сохранить вопросы').click());
    expect(save.mock.calls[0]?.[0].lines).toEqual([
      'Как вас зовут?',
      ...questions.slice(2),
      'Что вам интересно?',
    ]);
    expect(save.mock.calls[0]?.[2]).toBe('two');
  } finally {
    act(() => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});
