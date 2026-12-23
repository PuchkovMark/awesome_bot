import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { renderMeme } from '../src/tools/meme-render';
import { readScene, storedScene, sceneOptions } from '../src/tools/meme-scenes';
const pairs = [
  ['Переносим на пятницу', 'Год уточним'],
  ['Точно-точно?', 'Ну… почти!'],
  ['Сверхдолгосрочное\nпланирование', 'Начнём с кофе'],
  ['Встреча в пятницу', 'Какую именно, уточним'],
] as const;
test('одинаковые подписи, прежний рисунок, зал и два кадра на ширине 360', async () => {
  const thumbs: sharp.OverlayOptions[] = [];
  const out = process.env.MEME_COMPARISON_DIR;
  for (const [row, [top, bottom]] of pairs.entries()) {
    const full: Buffer[] = [];
    for (const scene of ['calendar', 'hall', 'postpone']) {
      const frame = await renderMeme(scene, top, bottom);
      if (typeof frame === 'string') throw Error(frame);
      full.push(Buffer.from(frame.base64, 'base64'));
    }
    for (const [column, img] of full.entries()) {
      expect(await sharp(img).metadata()).toMatchObject({ width: 1080, height: 1080 });
      expect(img.length).toBeLessThanOrEqual(2097152);
      if (out)
        await writeFile(join(out, row + 1 + '-' + ['old', 'hall', 'clock'][column] + '.jpg'), img);
      const input = await sharp(img).resize(360).png().toBuffer();
      thumbs.push({ input, top: row * 378, left: column * 378 });
    }
  }
  if (out)
    await sharp({
      create: { width: 1116, height: pairs.length * 378 - 18, channels: 3, background: '#e4e0db' },
    })
      .composite(thumbs)
      .jpeg({ quality: 95 })
      .toFile(join(out, 'compare.jpg'));
}, 90000);

test('перенос встречи, три переделки и прежний календарь', async () => {
  const history: string[] = [];
  const art = new Set<string>();
  for (const scene of ['postpone', 'hall', 'reaction', 'waiting'] as const) {
    expect(sceneOptions(history, history.length ? 'postpone' : null)).toContain(scene);
    const frame = await renderMeme(scene, 'Встреча в пятницу', 'Год уточним');
    if (typeof frame === 'string') throw Error(frame);
    art.add(
      (
        await sharp(Buffer.from(frame.base64, 'base64'))
          .extract({ left: 0, top: 220, width: 1080, height: 640 })
          .png()
          .toBuffer()
      ).toString('base64'),
    );
    history.unshift(readScene(storedScene(scene)));
  }
  expect(art.size).toBe(4);
  expect(readScene('postpone')).toBe('calendar');
  expect(sceneOptions([], 'calendar')).toContain('keep');
  expect(sceneOptions([])).not.toContain('calendar');
  expect(await renderMeme('postpone', 'Слово'.repeat(20), 'Что?')).toBe('shorten');
  expect(await renderMeme('postpone', '<Дата> & год', 'Ну… почти!')).toMatchObject({
    mediaType: 'image/jpeg',
  });
});
