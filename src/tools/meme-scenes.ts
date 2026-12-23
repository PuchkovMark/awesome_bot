import { formats } from './meme-formats';

// Собственные иллюстрации. В SVG попадают только заранее заданные фигуры.
export const scenes = {
  postpone: {
    hint: 'Два кадра с часами и исчезающим годом — перенос встречи на неопределённый срок',
    sky: '',
    art: '',
  },
  hall: { hint: 'Одинокий ведущий и пустые стулья — несостоявшаяся встреча', sky: '', art: '' },
  reaction: { hint: 'Крупный план усталого кота — опять перенесли', sky: '', art: '' },
  calendar: {
    hint: 'Пенёк с календарём — переносы',
    sky: '#ffd566',
    art: `<path fill="#f7a44c" stroke="none" d="M0 714 Q324 664 556 698 T1080 683V860H0Z"/>
      <ellipse cx="327" cy="754" rx="245" ry="35" stroke="none" fill="#202337" opacity=".17"/>
      <ellipse cx="764" cy="748" rx="220" ry="25" stroke="none" fill="#202337" opacity=".17"/>
      <g transform="translate(700 513) rotate(11)">
      <rect x="-170" y="-147" width="358" height="342" rx="32" fill="#ee5640"/>
      <rect x="-185" y="-163" width="350" height="330" rx="30" fill="#fff6da"/>
      <path d="M-185 -72H165M-115 -193V-129 M-12 -193V-129 M94 -193V-129"/>
      <path d="M-115 58Q-15 -87 94 41M58 62L126 76L114 8" stroke="#ee5640" stroke-width="25"/>
      <path d="M-140 164 Q35 160 86 72 Q115 134 165 135 Q134 193 36 193Z" fill="#fff6da"/>
      </g><path d="M911 333l46 -46m-12 108l59 -10"/>
      <g transform="rotate(-5 306 585)">
      <path d="M137 443 Q139 610 75 708Q96 739 160 723L206 758L289 735L409 762L427 720L494 725Q451 636 459 446Z" fill="#b96c40"/>
      <path d="M200 473L235 550L223 675L284 717L392 710L435 670L430 474Z" fill="#e99d5b" stroke="none"/>
      <path d="M185 524L169 582M169 661L150 698M248 706L246 738M383 693L396 739" stroke-width="11"/>
      <ellipse cx="298" cy="437" rx="161" ry="57" fill="#ffe1a0"/>
      <ellipse cx="302" cy="433" rx="93" ry="26" stroke-width="9" stroke="#ac5f42"/>
      <path d="M302 430Q252 339 285 287"/>
      <path d="M274 347Q170 366 157 267Q242 240 274 347M270 366Q297 276 405 284Q373 371 270 366" fill="#68c56b"/>
      <ellipse cx="285" cy="542" rx="15" ry="30" fill="#202337"/><ellipse cx="399" cy="542" rx="15" ry="30" fill="#202337"/>
      <path d="M316 606q29 30 57 -2"/></g>`,
  },
  waiting: {
    hint: 'улитка на гонке — мнимая скорость',
    sky: '#83ddd3',
    art: `<path d="M0 650L1080 557V860H0Z" stroke="none" fill="#517998"/>
      <path d="M0 808L1080 686" stroke="#fff0ac" stroke-width="18" stroke-dasharray="84 60"/>
      <path d="M33 319H250M118 385H326M38 461H224M26 554H153" stroke="#e2fff6" stroke-width="24"/>
      <path d="M897 648V264" stroke-width="12"/><path d="M901 270L1070 293L1048 427L901 404Z" fill="#fffdf0" stroke-width="10"/>
      <path d="M902 273L958 281L952 349L901 340ZM1015 288L1068 295L1058 362L1009 353ZM952 348L1009 354L1002 418L946 412Z" fill="#202337" stroke="none"/>
      <g transform="translate(495 548) rotate(-5) scale(1.46)">
        <ellipse cx="0" cy="121" rx="240" ry="18" fill="#202337" opacity=".27" stroke="none"/>
        <path d="M-51 74Q104 72 117 -69L188 -69Q170 11 207 56Q259 111 132 113H-186Q-290 113 -243 83Z" fill="#d9ed79"/>
        <circle cx="-56" cy="0" r="106" fill="#ff795d"/>
        <path d="M-138 48C-204 -88 21 -142 17 -31S-106 50 -79 -14Q-64 -43 -31 -9"/>
        <path d="M137 -65L120 -126M174 -69L205 -138"/>
        <circle cx="118" cy="-139" r="29" fill="#fff"/><circle cx="205" cy="-146" r="29" fill="#fff"/>
        <path d="M131 -138v4M217 -145v4M151 -25q16 13 30 0"/>
        <g transform="rotate(-8 -48 -137)"><rect x="-133" y="-200" width="165" height="95" rx="8" fill="#ffbd67" stroke-width="10"/>
        <path d="M-77 -198V-159L-54 -170L-33 -158V-198" fill="#fff5dc" stroke-width="8"/></g>
      </g>`,
  },
  choice: {
    hint: 'робот и кнопки — дилемма',
    sky: '#b2a1ef',
    art: `<path d="M0 228L363 503L201 220M1080 228L746 503L887 220M0 416L357 561L0 520M1080 436L765 570L1080 544" stroke="none" fill="#9480d5"/>
      <path d="M353 739V588H729V739" fill="#6698b2"/>
      <path d="M360 649Q248 493 182 582M718 655Q823 502 916 588" stroke-width="70"/>
      <path d="M360 649Q248 493 182 582M718 655Q823 502 916 588" stroke="#87bdca" stroke-width="40"/>
      <g transform="rotate(-6 540 470)">
        <path d="M537 321V259"/><circle cx="537" cy="253" r="22" fill="#ffbf43"/>
        <rect x="262" y="396" width="545" height="118" rx="28" fill="#5589ad"/>
        <rect x="302" y="312" width="469" height="280" rx="72" fill="#bde3ea"/>
        <rect x="350" y="368" width="373" height="169" rx="42" fill="#343750"/>
        <path d="M426 413L476 459L430 492M649 412L599 459L646 491" stroke="#ffe172" stroke-width="22"/>
        <path d="M506 500q31 -29 61 0" stroke="#ffe172" stroke-width="10"/>
      </g>
      <path d="M106 638Q113 549 202 553Q262 556 259 603L249 628L195 606L183 642Z M968 645Q956 547 883 552Q816 555 822 613L842 634L888 605L891 645Z" fill="#c8f2f2"/>
      <path d="M797 419Q738 479 792 493Q843 489 797 419Z" fill="#6ddbff" stroke-width="9"/>
      <path d="M121 681H964L1150 867H-70Z" fill="#69618e"/>
      <g fill="#353659"><ellipse cx="229" cy="759" rx="150" ry="46"/><ellipse cx="851" cy="759" rx="150" ry="46"/></g>
      <path d="M107 716V749C107 801 351 797 351 749V716" fill="#ca3258"/>
      <ellipse cx="229" cy="714" rx="122" ry="32" fill="#ff6f6f"/>
      <path d="M729 716V749C729 801 973 797 973 749V716" fill="#237e79"/>
      <ellipse cx="851" cy="714" rx="122" ry="32" fill="#62e5b3"/>
      <path d="M203 300l24 41M148 378l55 14M844 290l-19 43M911 342l-51 25" stroke="#fff0bf" stroke-width="19"/>`,
  },
  surprise: {
    hint: 'кот в шоке — открытие',
    sky: '#ffac93',
    art: `<path d="M0 275L272 418L122 220H282L441 409L495 220H609L665 431L849 220H997L809 442L1080 300V453L839 548L1080 538V700L788 747L1080 803V860H0V729L222 695L0 611V502L258 538L0 414" fill="#ff7565" stroke="none"/>
      <path d="M191 835Q82 681 217 470L191 286Q188 248 227 266L403 367Q540 337 672 366L867 265Q897 253 887 305L860 475Q991 692 883 835Z" fill="#ffce60"/>
      <path d="M254 403L243 323L330 375M752 378L834 323L820 406" fill="#f1898b" stroke-width="10"/>
      <path d="M451 367l29 65M539 355v66M625 365l-26 68" stroke="#b8643c" stroke-width="24"/>
      <circle cx="382" cy="573" r="120" fill="#fffef4"/><circle cx="696" cy="573" r="120" fill="#fffef4"/>
      <g fill="#202337"><circle cx="413" cy="571" r="45"/><circle cx="666" cy="571" r="45"/>
      <path d="M515 637L562 637L539 660Z"/><ellipse cx="539" cy="738" rx="49" ry="58"/></g>
      <g stroke="none" fill="white"><circle cx="399" cy="554" r="14"/><circle cx="652" cy="554" r="14"/></g>
      <path d="M249 659L95 631M252 700L111 734M821 658L983 634M823 699L970 731" stroke-width="11"/>
      <path d="M0 799H1080V870H0Z" fill="#76acb7"/>
      <path d="M240 830C203 688 449 688 406 830Z M672 830C638 688 880 688 839 830Z" fill="#fff0be"/>
      <path d="M301 786V828M349 786V828M732 786V828M780 786V828" stroke-width="10"/>`,
  },
  chaos: {
    hint: 'чашка и пожар — ложное спокойствие',
    sky: '#354c70',
    art: `<circle cx="362" cy="542" r="300" fill="#fc8a56" opacity=".17" stroke="none"/>
      <path d="M117 598Q41 454 158 354Q144 438 243 427Q185 312 391 239Q313 347 447 409Q516 428 512 297Q681 414 585 616Z" fill="#ff6241"/>
      <path d="M211 599Q145 494 286 433Q291 499 345 480Q389 445 367 376Q517 451 479 514L559 480L518 600Z" stroke="none" fill="#ffdc53"/>
      <path d="M294 578Q239 535 341 500L349 535L414 473L443 586" stroke="none" fill="#fff6b5"/>
      <path d="M0 725H1080V865H0Z" fill="#cb8259"/>
      <path d="M107 568L176 782H535L605 568Z" fill="#4c98a0"/>
      <path d="M231 611L250 731M350 611V731M465 611L447 731" stroke="#276572" stroke-width="18"/>
      <rect x="83" y="534" width="541" height="54" rx="22" fill="#79bec0"/>
      <path d="M104 323l-20 -27M616 315l18 -42M660 393l27 -13" stroke="#ffce54" stroke-width="19"/>
      <ellipse cx="794" cy="778" rx="228" ry="36" fill="#fbe0cd"/>
      <path d="M921 561Q1066 520 1038 635Q1016 724 919 700" stroke-width="58"/>
      <path d="M921 561Q1066 520 1038 635Q1016 724 919 700" stroke="#fbe0cd" stroke-width="29"/>
      <path d="M633 542Q633 775 739 775H843Q944 771 944 542Z" fill="#fff5db"/>
      <ellipse cx="788" cy="538" rx="155" ry="31" fill="#995434"/>
      <path d="M706 623q23 25 43 0M833 623q23 25 43 0M763 668q28 34 57 0" stroke-width="13"/>
      <path d="M750 456c-51 -51 46 -61 -2 -126M843 458c-57 -67 37 -84 -11 -157" stroke="#b5dce4" stroke-width="20"/>`,
  },
  victory: {
    hint: 'кубок утке — крохотная победа',
    sky: '#83c4f8',
    art: `<path d="M73 860L417 220H676L984 860" fill="#b3e7ff" stroke="none"/>
      <path d="M0 810H1080V880H0Z" fill="#5892cf"/>
      <path d="M90 818V709H334V646H752V753H988V818Z" fill="#ebe3ff"/>
      <path d="M334 819V646H752V819" fill="#916bd2"/>
      <path d="M538 667L559 706L606 715L573 747L578 789L538 768L498 789L504 747L473 715L517 706Z" fill="#ffcf43" stroke-width="11"/>
      <path d="M429 431Q274 345 334 500Q239 463 324 563Q350 640 500 641Q660 658 716 542Q767 454 684 472L615 484Z" fill="#fffaf1"/>
      <path d="M388 487Q315 308 498 282Q669 266 633 456" fill="#fffaf1"/>
      <path d="M423 379q24 -38 45 0M542 372q24 -40 45 0"/>
      <path d="M444 424Q470 381 507 408Q543 430 564 418Q554 499 462 470Z" fill="#ff9549"/>
      <path d="M503 540Q565 575 614 510" stroke-width="12"/>
      <g transform="translate(786 381) rotate(18)">
        <path d="M-60 -40H-145Q-149 70 -54 76M65 -40H145Q152 66 52 76" stroke="#c66b23" stroke-width="24"/>
        <path d="M-104 -77H106Q105 67 15 81V135H67V174H-67V135H-15V81Q-104 72 -104 -77Z" fill="#ffbf26"/>
        <path d="M-64 -38Q-65 9 -33 26" stroke="#fff3af" stroke-width="18"/>
      </g>
      <path d="M97 428l45 36M228 274l-12 47M953 529l52 22M228 579l-31 42" stroke="#fff28e" stroke-width="23"/>
      <path d="M303 357l-41 26M88 550l50 33M805 612l39 41M995 301l-40 49" stroke="#ff5565" stroke-width="23"/>
      <path d="M172 459L192 505L238 522L191 541L172 587L153 541L107 522L152 505Z M863 454L876 488L910 501L876 514L863 548L850 514L816 501L850 488Z" fill="#fffdd5" stroke-width="9"/>`,
  },
  ...formats,
};
export type MemeScene = keyof typeof scenes;
// Существующие подписи к прежним календарям сохраняют исходную иллюстрацию.
export const memeScenes = (Object.keys(scenes) as MemeScene[]).filter((s) => s !== 'calendar');
export function storedScene(scene: string) {
  return scene === 'postpone' ? 'meeting_clock' : scene === 'calendar' ? 'postpone' : scene;
}
export function readScene(scene: string) {
  return scene === 'meeting_clock' ? 'postpone' : scene === 'postpone' ? 'calendar' : scene;
}

export function illustration(scene: MemeScene) {
  const { sky, art } = scenes[scene];
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1080">
    <rect width="1080" height="1080" fill="#202337"/>
    <svg y="220" width="1080" height="640" viewBox="0 220 1080 640" overflow="hidden">
      <rect y="220" width="1080" height="640" fill="${sky}"/>
      <g stroke="#202337" stroke-width="15" stroke-linejoin="round" stroke-linecap="round" fill="none">${art}</g>
    </svg></svg>`);
}

export function sceneOptions(
  recent: readonly string[],
  original?: string | null,
): (MemeScene | 'keep')[] {
  const excluded = new Set([...recent.slice(0, 2), original]);
  const available: (MemeScene | 'keep')[] = memeScenes.filter((scene) => !excluded.has(scene));
  if (original && Object.hasOwn(scenes, original)) available.push('keep');
  return available;
}
