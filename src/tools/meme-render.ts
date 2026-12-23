import { meeting, meetingHeights, type MeetingScene } from './meme-meeting';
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
  if (scene === 'calendar') return legacyCalendar(top, bottom);
  const custom = Object.hasOwn(meetingHeights, scene) ? (scene as MeetingScene) : undefined;
  const height = custom ? meetingHeights[custom] : 220;
  const art = custom ? meeting(custom) : illustration(scene as keyof typeof scenes);
  const layers = [];
  for (const [first, line] of [
    [true, top],
    [false, bottom],
  ] as const) {
    const layer = await typeset(sharp, line, first, height, !!custom);
    if (!layer) return 'shorten';
    layers.push(layer);
  }
  const photo = await sharp(art).composite(layers).jpeg({ quality: 94 }).toBuffer();
  return { mediaType: 'image/jpeg', base64: photo.toString('base64') };
}

function variants(line: string) {
  if (line.includes('\n')) return [line];
  const alternatives = [line];
  const breaks = [...line.matchAll(/ +/gu)].filter((m) => {
    const before = line.slice(0, m.index);
    const after = line.slice(m.index + m[0].length);
    return (
      !/(?:^| )(?:в|на|к|по|от|за|со|с|из|у|и|о|а|но|не|для|до|под|над|или)$/iu.test(before) &&
      !/^\p{P}(?: |$)/u.test(after) &&
      after.length > 2
    );
  });
  for (const match of breaks
    .sort((a, b) => Math.abs(a.index - line.length / 2) - Math.abs(b.index - line.length / 2))
    .slice(0, 4))
    alternatives.push(
      line.slice(0, match.index) + '\n' + line.slice(match.index + match[0].length),
    );
  return alternatives;
}
async function typeset(
  sharp: typeof import('sharp'),
  line: string,
  top: boolean,
  height: number,
  custom: boolean,
) {
  const options = variants(line);
  const color = custom ? (top ? '#24223f' : '#fff4cf') : '#fffbec';
  for (const size of [94, 86, 80, 74, 68, 62, 56, 50]) {
    for (const option of options) {
      const escaped = option
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
      const { info, data } = await sharp({
        text: {
          text: '<span foreground="' + color + '">' + escaped + '</span>',
          font: 'DejaVu Sans Bold ' + size,
          fontfile,
          align: 'center',
          rgba: true,
        },
      })
        .png()
        .toBuffer({ resolveWithObject: true });
      if (info.width <= 1000 && info.height <= height - (custom ? 25 : 42))
        return {
          input: data,
          top: Math.round((top ? 0 : 1080 - height) + (height - info.height) / 2),
          left: Math.round((1080 - info.width) / 2),
        };
    }
  }
}

// Только замена подписи к доставленному до обновления календарю.
async function legacyCalendar(top: string, bottom: string): Promise<PresentationImage | 'shorten'> {
  const { default: sharp } = await import('sharp');
  const scene = 'calendar';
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
