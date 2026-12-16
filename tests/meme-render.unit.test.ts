import { test, expect } from 'vitest';
import sharp from 'sharp';
import { writeFile } from 'node:fs/promises';
import { renderMeme } from '../src/tools/meme-render';
const samples = [
  ['postpone', 'Переносим на пятницу', 'Год уточним'],
  ['waiting', 'Заказ уже в пути', 'С 2021 года'],
  ['choice', '«Всё по плану»', 'План опять поменялся'],
  ['surprise', 'Ещё пять минут 😁', 'И уже понедельник'],
  ['postpone', 'Встреча — завтра', 'Завтра напишем снова'],
  ['waiting', 'Доедем к обеду', 'Осталось понять, к чьему'],
  ['choice', 'Сверхдолгосрочное\nпланирование', 'Начнём с кофе'],
  ['surprise', 'Я просто нажал <ОК>', 'Всё исчезло & вернулось'],
  ['waiting', 'Подожди минутку', 'Осталось 99%'],
  ['postpone', 'Точно-точно?', 'Ну… почти!'],
] as const;

test.each(samples.map((s, index) => [index, ...s] as const))(
  'две области %i, %s',
  async (i, scene, top, bottom) => {
    const img = await renderMeme(scene, top, bottom);
    if (typeof img === 'string') throw Error(img);
    const photo = Buffer.from(img.base64, 'base64');
    const meta = await sharp(photo).metadata();
    expect(meta).toMatchObject({ width: 1080, height: 1080, format: 'jpeg' });
    const preview = await sharp(photo).resize(360).jpeg({ quality: 82 }).toBuffer();
    for (const offset of [0, 287]) {
      const { data, info } = await sharp(preview)
        .extract({ top: offset, left: 0, width: 360, height: 73 })
        .greyscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(data.some((v) => v > 220)).toBe(true);
      expect(
        data.some(
          (value, index) =>
            value > 185 &&
            (index % info.width < 7 ||
              index % info.width > 352 ||
              index / info.width < 3 ||
              index / info.width > 70),
        ),
      ).toBe(false);
    }
    if (process.env.MEME_PREVIEWS)
      await writeFile(process.env.MEME_PREVIEWS + '/' + i + '.jpg', preview);
  },
);
test('отказывается от подмены шаблона, недоступных символов и обрезки надписи', async () => {
  expect(await renderMeme('https://example.com/', 'да', 'нет')).toBe('unsupported');
  expect(await renderMeme('choice', 'да', '🧑‍🌾')).toBe('unsupported');
  expect(await renderMeme('choice', 'длинная строка '.repeat(10), 'нет')).toBe('shorten');
  expect(await renderMeme('waiting', '\0', 'нет')).toBe('unsupported');
});
