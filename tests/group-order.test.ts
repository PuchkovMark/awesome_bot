import { expect, test } from 'vitest';
import { photoOrderProblem } from '../src/contracts/photo-order';
import { submittedFields } from '../src/core/questionnaire/submitted-form';

test('число отдельных снимков и разрешение доставки отличаются от числа предметов в кадре', () => {
  for (const text of [
    'Пенёк, пришли 15 фото в 4К',
    'Найди пятнадцать снимков',
    'Две картинки в 4k',
    'Нарисуй Венеру в 4К',
  ])
    expect(photoOrderProblem(text, 3)).toBeDefined();
  expect(photoOrderProblem('Найди одно фото с пятнадцатью соснами', 3)).toBeUndefined();
  expect(photoOrderProblem('Найди три снимка', 3)).toBeUndefined();
  expect(photoOrderProblem('Нарисуй две картинки', 1)).toBeDefined();
});

test('отклоняет чужую и неоднозначную анкету и не принимает слова из поручения как значение поля', () => {
  for (const source of [
    'Анкета Маши\nИмя: Маша',
    'Пересылаю его анкету\nИмя: Стас',
    'Моя анкета\nИмя: Алёна\nМоя анкета\nИмя: Маша',
  ])
    expect(submittedFields(source, [], []).fields).toEqual([]);
  expect(submittedFields('Меня зовут Маша', [], [{ field: 'имя', value: 'Даша' }]).fields).toEqual(
    [],
  );
});
