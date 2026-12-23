// Оригинальные иллюстрации встречи. В SVG попадают только константы.
const ink = '#24223f';
const cream = '#fff4cf';
function host(tired: boolean) {
  const eyes = [-58, 58]
    .map(
      (x) => `<g transform="translate(${x},-5)">
 <ellipse rx="41" ry="46" fill="#fffdf5"/>
 <ellipse cx="${tired ? -9 : 12}" cy="${tired ? 10 : -4}" rx="16" ry="26" fill="${ink}"/>
 <circle cx="${tired ? -14 : 6}" cy="${tired ? 1 : -14}" r="8" fill="white" stroke="none"/>
 ${tired ? '<path d="M-41 0A41 46 0 0 1 41 0Z" fill="#ee8c39"/><path d="M-21 54l22 4 20 -6" fill="none"/>' : ''}</g>`,
    )
    .join('');
  return `<g stroke="${ink}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round">
 <path d="M-120 235Q-110 54 0 55Q117 68 125 235Z" fill="#238386"/>
 <path d="M-75 94L-30 175 0 133 43 177 90 96Z" fill="${cream}"/>
 <path d="M-142 -25 Q-167 -184 -131 -155L-52 -99Q0 -111 52 -99L131 -155Q164 -178 142 -22C220 170 -218 170 -142 -25" fill="#ffab40"/>
 <path d="M-130 -65L-126 -119 -82 -83M130 -65L126 -119 82 -83" fill="#ee6545" stroke="none"/>
 <path d="M-34 -90l14 26 6 -31 13 35 10 -35 8 31 16 -27" fill="#cf532e" stroke="none"/>
 <path d="M-107 50Q0 -22 107 50Q97 102 0 107Q-92 104 -107 50" fill="${cream}" stroke="none"/>
 ${eyes}
 <path d="M-12 27Q0 21 12 27L0 38Z" fill="#d64248"/>
 ${tired ? '<path d="M-28 71q24 -25 55 -6M-94 -66l43 -13M94 -66l-43 -13" fill="none"/>' : '<path d="M-44 52q47 13 88 -5Q4 132 -44 52" fill="#ec5652"/><path d="M-91 -61q14 -19 39 -17M52 -78q28 -5 37 17" fill="none"/>'}
 <path d="M-102 42l-83 -12M-102 60l-76 16M102 42l83 -12M102 60l76 16" fill="none"/>
 </g>`;
}
function hall() {
  const chairs = Array.from({ length: 14 }, (_, i) => {
    const x = (i % 7) * 180 - 2 + (i > 6 ? 30 : 0);
    return `<g transform="translate(${x},${i < 7 ? 676 : 805})">
 ${
   x < 440
     ? `<path d="M-58 -18L-65 -115 -23 -85Q0 -93 22 -85L66 -115 59 -15Z" fill="${['#df6840', '#a77c82', '#f6ce73'][i % 3]}"/>
 <path d="M-54 -33L-97 -113l-20 -10q-13 -30 14 -34q24 -6 28 31l42 57M44 -41l32 -95q21 -29 36 -7l-27 107" fill="#ffaf4d"/>`
     : ''
 }
 <rect x="-76" width="152" y="-32" height="142" rx="32" fill="${x < 440 ? '#c84246' : '#4d6190'}"/>
 <path d="M-58 95V12Q-58 -12 -32 -12H39" stroke="${x < 440 ? '#fa8868' : '#849ec9'}" stroke-width="8" fill="none"/>
 </g>`;
  }).join('');
  return `<rect width="1080" height="1080" fill="#374d77"/>
 <path d="M0 0H508L362 931H0" fill="#ffac34"/>
 <path d="M0 200L453 451 0 372M244 200L476 494 400 200M835 200L480 842 1080 842 901 200" fill="#ffefb0" opacity=".35"/>
 <g fill="#faffdf" stroke="${ink}" stroke-width="9">
 <path d="M106 247h253v122H106z" fill="${cream}"/>
 <path d="M120 275h225" stroke="#e34c44" stroke-width="26"/>
 <path d="M141 320l22 20 26 -40M212 320l22 20 26 -40M283 320l22 20 26 -40" stroke="#299180" fill="none"/>
 <path d="M561 234h-63v55h63l43 -29z" fill="#f96945"/>
 <g transform="translate(777 391) rotate(8) scale(1.06)">${host(true)}</g>
 <path d="M611 589Q534 382 600 442" fill="none"/>
 <rect x="556" y="411" width="78" height="35" rx="17" fill="${ink}"/>
 <path d="M544 555H968L934 738H585Z" fill="#a55245"/>
 <path d="M538 546H976V592H538Z" fill="#e99358"/>
 <path d="M702 573q0 -65 80 -27l10 29Z" fill="#ffc777"/>
 ${chairs}</g>
 <g fill="${cream}"><path d="M964 288l58 -35 6 25zM964 324l65 9 -12 23zM60 270l-28 53 21 6z"/></g>`;
}
function waiting(late: boolean) {
  const marks = Array.from(
    { length: 12 },
    (_, i) => `<path transform="rotate(${30 * i})" d="M0 -125v18"/>`,
  ).join('');
  return `<g transform="translate(0 ${late ? 552 : 0})">
 <rect width="1080" height="528" fill="${late ? '#203454' : '#ffb741'}"/>
 <path d="M0 110L595 528H245L0 295M260 0L606 471 458 0M1080 57L668 486 1080 238" fill="${late ? '#364973' : '#ffd873'}"/>
 <g stroke="${ink}" stroke-linejoin="round" stroke-width="10">
 <g transform="translate(191 ${late ? 154 : 330}) rotate(${late ? 12 : -6}) scale(.87)">
 <circle cy="7" r="148" fill="#ed5543"/>
 <circle r="140" fill="${cream}"/>
 ${marks}<path d="M0 -91V0L${late ? '-76 -4' : '70 -28'}" fill="none" stroke-linecap="round" stroke-width="16"/>
 <circle r="10" fill="#ec6540"/></g>
 <g transform="translate(540 ${late ? 158 : 334}) rotate(${late ? 10 : -7}) scale(.87)">${host(late)}</g>
 <rect x="746" y="${late ? 67 : 246}" width="308" height="176" rx="24" fill="${ink}"/>
 <text x="900" y="${late ? 178 : 357}" font-family="DejaVu Sans" font-weight="bold" text-anchor="middle" font-size="77" fill="${late ? '#fa7b5c' : '#6ee2ba'}" stroke="none">${late ? '20??' : '2026'}</text>
 <path d="M0 ${late ? 291 : 475}h1080v56H0Z" fill="#9e5046"/>
 <g transform="translate(748 ${late ? 229 : 413})">
 <path d="M36 -19Q116 -31 80 19Q72 30 44 28" fill="none" stroke-width="16"/>
 <path d="M-52 -36H56L43 56H-39Z" fill="${cream}"/><path d="M-40 10h86" stroke="#ed5845" stroke-width="20"/></g>
 ${late ? '<path d="M0 0L131 134M0 88Q29 53 93 91Q54 37 90 0M0 148Q37 95 136 137Q96 58 144 0" stroke="#e0e7e7" fill="none" stroke-width="5"/>' : ''}
 </g></g>`;
}
function reaction() {
  return `<rect width="1080" height="1080" fill="#e95146"/>
<g fill="#ffca58">${Array.from({ length: 18 }, (_, i) => `<path transform="rotate(${i * 20} 540 570)" d="M540 570L470 -200H650Z"/>`).join('')}</g>
<g transform="translate(540 551) scale(1.93)">${host(true)}</g>
<g fill="#fff4cf" stroke="#24223f" stroke-width="12"><path d="M75 325l78 32 -40 86 -73 -31Z"/><path d="M914 573l125 -48 18 122 -124 33Z"/></g>
<g stroke="#24223f" stroke-width="15" stroke-linecap="round"><path d="M65 550l62 20M97 631l35 -16M884 417l71 -56M915 452l89 -8"/></g>`;
}
export const meetingHeights = { postpone: 183, hall: 218, reaction: 205 } as const;
export type MeetingScene = keyof typeof meetingHeights;
export function meeting(scene: MeetingScene) {
  const height = meetingHeights[scene];
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080">
 <rect width="1080" height="1080" fill="${ink}"/>${scene === 'postpone' ? waiting(false) + waiting(true) : scene === 'hall' ? hall() : reaction()}
 <path d="M0 0h1080v${height}H0Z" fill="${cream}"/>
 <path d="M0 ${1080 - height}h1080v${height}H0Z" fill="${ink}"/></svg>`);
}
