import { expect, test } from 'vitest';
import {
  buildPresentation,
  parsePresentation,
  requestedSlideCount,
} from '../src/documents/presentation';

test('сборщик принимает ровно указанное число слайдов с текстом, который помещается в поля', async () => {
  const valid = {
    title: 'План практикума',
    slides: [{ title: 'Начало', bullets: ['Встреча в библиотеке.'] }],
  };
  expect(requestedSlideCount('Сделай презентацию на четыре слайда')).toBe(4);
  expect(parsePresentation(JSON.stringify(valid), 4)).toBeUndefined();
  expect(
    parsePresentation(
      JSON.stringify({
        ...valid,
        slides: [{ ...valid.slides[0], bullets: ['Май '.repeat(145)] }],
      }),
      1,
    ),
  ).toBeUndefined();
  const plan = parsePresentation(JSON.stringify(valid), 1)!;
  const file = await buildPresentation(plan, new Map());
  expect(file.name).toBe('presentation.pptx');
  expect(Buffer.from(file.bytes).subarray(0, 4)).toEqual(Buffer.from('504b0304', 'hex'));
  expect(Buffer.from(file.bytes).includes(Buffer.from('ppt/slides/slide1.xml'))).toBe(true);
  expect(Buffer.from(file.bytes).includes(Buffer.from('ppt/slides/slide2.xml'))).toBe(false);
});
