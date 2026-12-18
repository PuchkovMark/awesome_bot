import { illustration, scenes } from './meme-scenes';
export { memeScenes } from './meme-scenes';
import { access } from 'node:fs/promises';
import type { PresentationImage } from '../contracts/presentation-image';

// Свои рисунки. Единственный изменяемый слой — текст Pango, без SVG из чата.
const fontfile = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
// Набор знаков в DejaVu Sans Bold из fonts-dejavu-core. Не подменяем
// неподдерживаемые составные эмодзи пустым квадратом.
const supported =
  /^[\u0020-\u007e\u00a0«»°©®±×÷ЁёА-Яа-я№₽–—‘’“”„…→←♥★☺\n\u{1f600}-\u{1f623}\u{1f625}-\u{1f62b}\u{1f62d}-\u{1f640}\u{1f643}]+$/u;

export async function renderMeme(
  scene: string,
  top: string,
  bottom: string,
): Promise<PresentationImage | 'shorten' | 'unsupported'> {
  if (!Object.hasOwn(scenes, scene) || ![top, bottom].every((t) => t.trim() && supported.test(t)))
    return 'unsupported';
  if ([top, bottom].some((t) => t.length > 160)) return 'shorten';
  await access(fontfile);
  const { default: sharp } = await import('sharp');
  const layers = [];
  for (const [offset, line] of [
    [0, top],
    [860, bottom],
  ] as const) {
    const escaped = line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    let placed = false;
    for (const size of [82, 72, 62, 54, 48]) {
      const { data, info } = await sharp({
        text: {
          text: '<span foreground="#fffbec">' + escaped + '</span>',
          font: 'DejaVu Sans Bold ' + size,
          fontfile,
          width: 1000,
          align: 'center',
          wrap: 'word-char',
          rgba: true,
        },
      })
        .png()
        .toBuffer({ resolveWithObject: true });
      if (info.height > 178 || info.width > 1000) continue;
      layers.push({
        input: data,
        top: offset + Math.floor((220 - info.height) / 2),
        left: Math.floor((1080 - info.width) / 2),
      });
      placed = true;
      break;
    }
    if (!placed) return 'shorten';
  }
  const photo = await sharp(illustration(scene as keyof typeof scenes))
    .composite(layers)
    .jpeg({ quality: 92 })
    .toBuffer();
  return { mediaType: 'image/jpeg', base64: photo.toString('base64') };
}
