import { access } from 'node:fs/promises';
import type { PresentationImage } from '../contracts/presentation-image';

// Свои рисунки. Единственный изменяемый слой — текст Pango, без SVG из чата.
const fontfile = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
const scenes = {
  postpone: {
    sky: '#ffd566',
    ground: '#f7a44c',
    prop: `<g transform="translate(700 513) rotate(11)">
      <rect x="-170" y="-147" width="358" height="342" rx="32" fill="#ee5640"/>
      <rect x="-185" y="-163" width="350" height="330" rx="30" fill="#fff6da"/>
      <path d="M-185 -72H165M-115 -193V-129 M-12 -193V-129 M94 -193V-129"/>
      <path d="M-115 58Q-15 -87 94 41M58 62L126 76L114 8" stroke="#ee5640" stroke-width="25"/>
      <path d="M-140 164 Q35 160 86 72 Q115 134 165 135 Q134 193 36 193Z" fill="#fff6da"/>
      </g><path d="M911 333l46 -46m-12 108l59 -10"/>`,
  },
  waiting: {
    sky: '#98e1d9',
    ground: '#51b5b4',
    prop: `<g transform="translate(727 572)">
      <path d="M-77 64Q120 77 124 -92L186 -92Q166 22 212 78Q239 136 127 140H-151Q-254 140 -218 113Z" fill="#d9ed79"/>
      <circle cx="-51" cy="-3" r="125" fill="#f7724d"/>
      <path d="M-156 59C-223 -85 8 -166 29 -34S-126 61 -74 -10"/>
      <path d="M143 -92L110 -154M172 -92L217 -154"/>
      <circle cx="107" cy="-165" r="18" fill="#fff"/><circle cx="220" cy="-164" r="18" fill="#fff"/>
      <path d="M156 -39q16 13 30 0"/>
      <g transform="rotate(-6 -58 -176)"><rect x="-158" y="-266" width="201" height="137" rx="8" fill="#ffbd67"/>
      <path d="M-85 -262V-201L-56 -214L-31 -199V-262" fill="#fff5dc"/></g></g>
      <path d="M533 546H465 M521 622H487"/>`,
  },
  choice: {
    sky: '#cabfff',
    ground: '#9685df',
    prop: `<g transform="translate(766 500)"><rect x="-24" y="-45" width="48" height="286" rx="8" fill="#dfa56b"/>
      <path d="M-209 -121L-90 -216V-168H120V-70H-90V-25Z" fill="#fff3d9"/>
      <path d="M-148 19H88V-28L212 70L88 163V117H-148Z" fill="#ff765b"/>
      <circle cx="0" cy="-114" r="10"/><circle cx="0" cy="68" r="10"/></g>`,
  },
  surprise: {
    sky: '#ffab9f',
    ground: '#fa7984',
    prop: `<path d="M706 257L774 376L930 291L886 447L1014 500L890 581L918 719L770 644L628 746L639 607L511 582L600 467L514 348L679 376Z" fill="#ffdf63"/>
      <g transform="rotate(12 762 493)" fill="#202337"><path d="M720 360H804L787 529H738Z"/><circle cx="762" cy="592" r="27"/></g>`,
  },
};
export const memeScenes = Object.keys(scenes);

function illustration(scene: keyof typeof scenes) {
  const { sky, ground, prop } = scenes[scene];
  const eyes =
    scene === 'waiting'
      ? '<path d="M272 553l45 4m67 0l45 -4M314 611h50"/>'
      : `<ellipse cx="285" cy="542" rx="15" ry="30" fill="#202337"/><ellipse cx="399" cy="542" rx="15" ry="30" fill="#202337"/>` +
        (scene === 'surprise'
          ? '<ellipse cx="344" cy="618" rx="23" ry="29" fill="#202337"/>'
          : '<path d="M316 606q29 30 57 -2"/>');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080">
    <rect width="1080" height="1080" fill="#202337"/><rect y="220" width="1080" height="640" fill="${sky}"/>
    <path fill="${ground}" d="M0 714 Q324 664 556 698 T1080 683V860H0Z"/>
    <g stroke="#202337" stroke-width="15" stroke-linejoin="round" stroke-linecap="round" fill="none">
      <ellipse cx="327" cy="754" rx="245" ry="35" stroke="none" fill="#202337" opacity=".17"/>
      <ellipse cx="764" cy="748" rx="220" ry="25" stroke="none" fill="#202337" opacity=".17"/>
      ${prop}
      <g transform="rotate(-5 306 585)">
      <path d="M137 443 Q139 610 75 708Q96 739 160 723L206 758L289 735L409 762L427 720L494 725Q451 636 459 446Z" fill="#b96c40"/>
      <path d="M200 473L235 550L223 675L284 717L392 710L435 670L430 474Z" fill="#e99d5b" stroke="none"/>
      <path d="M185 524L169 582M169 661L150 698M248 706L246 738M383 693L396 739" stroke-width="11"/>
      <ellipse cx="298" cy="437" rx="161" ry="57" fill="#ffe1a0"/>
      <ellipse cx="302" cy="433" rx="93" ry="26" stroke-width="9" stroke="#ac5f42"/>
      <path d="M302 430Q252 339 285 287"/>
      <path d="M274 347Q170 366 157 267Q242 240 274 347M270 366Q297 276 405 284Q373 371 270 366" fill="#68c56b"/>
      ${eyes}
      </g></g></svg>`);
}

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
