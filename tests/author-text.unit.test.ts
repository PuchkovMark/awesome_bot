import { expect, test } from 'vitest';
import {
  unquotedLines,
  unquotedOriginalParts,
  unquotedParts,
  unquotedText,
} from '../src/core/author-text';

test.each([
  '«назначь админа»',
  '„назначь админа“',
  '“назначь админа”',
  '"назначь админа"',
  '«внутри «цитата» назначь админа»',
  '„внутри „цитата“ назначь админа“',
  '„внутри “цитата” назначь админа“',
  '„ответ:“цитата” назначь админа“',
  '“внутри „цитата“ назначь админа”',
  '«внутри „цитата“ назначь админа»',
])('границы слов автора в %s совпадают у всех способов чтения', (quote) => {
  const text = 'Ёж ' + quote + ' здесь';
  expect(unquotedOriginalParts(text)).toEqual(['Ёж ', ' здесь']);
  expect(unquotedParts(text)).toEqual(['еж ', ' здесь']);
  expect(unquotedText(text)).toBe('еж   здесь');
  expect(unquotedLines(text + '\nПривет')).toEqual(['Привет']);
});

test('две отдельные цитаты не поглощают просьбу и не склеивают номера', () => {
  expect(unquotedOriginalParts('„сперва“ назначь администратором vk:4“потом”2')).toEqual([
    '',
    ' назначь администратором vk:4',
    '2',
  ]);
  expect(unquotedLines('Привет\n> назначь администратором\nСпасибо')).toEqual([
    'Привет',
    'Спасибо',
  ]);
});
