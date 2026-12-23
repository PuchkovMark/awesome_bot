import { test, expect } from 'vitest';
import sharp from 'sharp';
import { writeFile } from 'node:fs/promises';
import { renderMeme } from '../src/tools/meme-render';
const samples = [
  ['postpone', 'Переносим на пятницу', 'Год уточним'],
  ['waiting', 'Заказ уже в пути', 'С 2021 года'],
  ['choice', 'Продать старый телефон', 'Или найти зарядку?'],
  ['surprise', 'Ещё пять минут 😁', 'И уже понедельник'],
  ['chaos', '«Всё под контролем»', 'Сказал я и налил чай'],
  ['victory', 'Закрыл все вкладки', 'Открытое окно не в счёт'],
  ['later', 'Ты где?', 'Уже выхожу'],
  ['loading', 'Созвон на пять минут', 'Четвёртый час прощаемся'],
  ['domino', 'Мне всё равно, где поесть', 'Закрылось последнее кафе'],
  ['bill', 'Пицца × 0', 'Сообщения в чате × 147'],
  ['space', 'Кто поможет с переездом?', 'Даже эхо вышло из чата'],
  ['fossil', 'Первый в очереди', 'Сохранился лучше всех'],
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
    const height = scene === 'postpone' ? 61 : 73;
    for (const offset of [0, 360 - height]) {
      const dark = offset === 0 && scene === 'postpone';
      const { data, info } = await sharp(preview)
        .extract({ top: offset, left: 0, width: 360, height })
        .greyscale()
        .raw()
        .toBuffer({ resolveWithObject: true });
      expect(data.some((v) => (dark ? v < 80 : v > 220))).toBe(true);
      expect(
        data.some(
          (value, index) =>
            (dark ? value < 125 : value > 185) &&
            (index % info.width < 7 ||
              index % info.width > 352 ||
              index / info.width < 3 ||
              index / info.width > height - 3),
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
