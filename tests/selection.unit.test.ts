import { expect, test } from 'vitest';
import { visibleSelectionLinks, selectionNumbers } from '../src/core/selection';

test('после разбиения номера относятся только к ссылкам в подтверждённой части', () => {
  const page = 'https://news.example/page';
  const next = 'https://news.example/other';
  const first = '1. Объявление без страницы\n2. Праздник ';
  const rest = page + '\n3. Выставка ' + next;
  expect([...visibleSelectionLinks(first + rest)]).toEqual([
    [page, 2],
    [next, 3],
  ]);
  expect([...visibleSelectionLinks(first)]).toEqual([]);
  expect([...visibleSelectionLinks(rest)]).toEqual([[next, 3]]);
  expect([...visibleSelectionLinks('1. А ' + page + '\n3. Б ' + page)]).toEqual([]);
});

test('порядок позиций сохраняется, цифры и слова в цитатах не выбирают файлы', () => {
  expect(selectionNumbers('[club314|Пенёк] Пришли шестую, вторую и 10-ю. «И третью»')).toEqual([
    6, 2, 10,
  ]);
  expect(selectionNumbers('Пришли №3, 1 и 2, в этом порядке')).toEqual([3, 1, 2]);
  expect(selectionNumbers('Покажи четвертое, а затем восьмое')).toEqual([4, 8]);
});
