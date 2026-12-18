// Геометрия задана в координатах холста. Подписи остаются отдельными слоями.
const skyline = `<path d="M0 723V566H48V598H89V483H158V669H201V561H298V630H413V516H496V576H540V754Z" fill="#344468" stroke="none"/>
<path d="M105 516h32M105 552h32M105 589h32M220 584h55M428 548h54M428 589h54" stroke="#ffdf95" stroke-width="13"/>
<path d="M0 739H540" stroke-width="36"/><path d="M92 709H474M132 711V808M430 711V808" stroke="#172539" stroke-width="22"/>`;
const person = `<path d="M262 640L220 687L174 700L173 790M246 690L222 756L259 786" stroke-width="37"/>
<path d="M275 516Q300 559 282 665H199Q199 561 232 519Z" fill="#ee5f48"/>
<circle cx="245" cy="479" r="61" fill="#ffca8a"/>
<path d="M171 468Q170 390 242 396Q329 398 316 473L258 459L228 487Z" fill="#202337"/><path d="M275 489v6"/>
<path d="M248 577L277 603L350 557" stroke-width="26"/><rect x="325" y="507" width="45" height="76" rx="8" fill="#e6faff" transform="rotate(16 349 540)" stroke-width="10"/>`;
const dot = (y: number) => `<circle cy="${y}" r="7" fill="#202337" stroke="none"/>`;
const domino = (x: number, scale: number, angle: number, fill: string) =>
  `<g transform="translate(${x} 747) rotate(${angle}) scale(${scale})" stroke-width="6">
  <rect x="-26" y="-148" rx="6" width="52" height="148" fill="${fill}"/><path d="M-25 -73H25"/>
  ${dot(-111)}<g transform="translate(-10 0)">${dot(-51)}</g><g transform="translate(10 0)">${dot(-20)}</g></g>`;

export const formats = {
  later: {
    hint: 'день и ночь на лавочке — всё ещё ждём',
    sky: '#ffcf94',
    art: `<circle cx="410" cy="326" r="66" fill="#fb7745" stroke="none"/>
      <path d="M30 341H210M62 378H257M295 419H512" stroke="#fff0ca" stroke-width="19"/>
      ${skyline}${person}
      <g transform="translate(540 0)"><rect y="220" width="540" height="640" fill="#5968a1" stroke="none"/>
      <path d="M410 248C299 313 424 447 491 352C490 479 256 414 334 288Q361 251 410 248" fill="#fff9cb" stroke="none"/>
      <path d="M89 310v31M74 325h31M142 422h18M151 413v18M248 311h20M258 301v20" stroke="#fff" stroke-width="8"/>
      ${skyline}${person}<path d="M254 488L298 475Q332 521 285 597Q249 535 254 488" fill="white" stroke-width="8"/>
      </g><path d="M540 220V860" stroke-width="21"/>`,
  },
  loading: {
    hint: 'загрузка застыла в самом конце',
    sky: '#23233a',
    art: `<g stroke-linejoin="miter" stroke-width="14">
    <path d="M97 293H1017V817H97Z" fill="#101521"/><rect x="73" y="267" width="914" height="518" fill="#fcf7ee"/>
    <path d="M74 268H986V365H74Z" fill="#887af0"/>
    <path d="M908 294l43 43M951 294l-43 43M111 319h65" stroke="#fff9ef"/>
    <rect x="134" y="487" width="783" height="122" fill="#cbc8e7"/>
    <path d="M147 501H867V595H147Z" stroke="none" fill="#31bf92"/>
    <path d="M170 519H836" stroke="#95f4b3"/>
    <path d="M185 496v104m66 0V496m66 0v104m66 0V496m66 0v104m66 0V496m66 0v104m66 0V496m66 0v104m66 0V496m66 0v104" stroke="#fcf7ee" stroke-width="10"/>
    <path d="M758 560L962 678L876 704L913 774L852 805L816 730L752 785Z" fill="#ffcc50"/>
    <path d="M180 681H565" stroke="#7674b0" stroke-width="31" stroke-dasharray="38 28"/></g>`,
  },
  domino: {
    hint: 'домино — мелочь запустила цепочку бед',
    sky: '#ffe4b8',
    art: `<path d="M0 747H1080V860H0Z" fill="#eeac83"/>
      <path d="M40 671l59 14M65 616l55 31M115 581l37 56" stroke="#db513a"/>
      ${domino(103, 0.85, 63, '#fffaf0')}${domino(211, 1.2, 41, '#fffaf0')}${domino(340, 1.55, 27, '#fffaf0')}
      ${domino(493, 2.06, 15, '#fffaf0')}${domino(663, 2.65, 6, '#fffaf0')}${domino(906, 3.23, 0, '#ff6850')}
    `,
  },
  bill: {
    hint: 'кассовый чек — посчитай абсурдный итог',
    sky: '#146655',
    art: `<path d="M0 270L1080 704M0 410L1080 844M0 550L744 860M310 220L1080 534M712 220L1080 372" stroke="#197661" stroke-width="48"/>
    <rect x="124" y="260" width="838" height="540" rx="53" fill="#243946"/>
    <rect x="167" y="297" width="744" height="453" rx="30" fill="#b0d6c4"/>
    <path d="M231 416H848" stroke-width="44"/><circle cx="813" cy="346" r="20" fill="#ffbf43" stroke-width="8"/>
    <path d="M268 418H817V766L780 801L745 763L706 800L671 764L632 802L593 763L557 801L519 763L481 802L439 766L394 801L354 765L312 802L268 765Z" fill="#fff9d6"/>
    <path d="M317 478H589M672 478H766M317 534H461M672 534H766" stroke-width="20"/>
    <path d="M313 588H773" stroke-dasharray="17 17" stroke-width="8"/>
    <path d="M321 677H761" stroke-linecap="butt" stroke-width="89" stroke-dasharray="9 6 4 7 13 11 19 4 6 14 9 3"/>
    <path d="M69 387L146 452M31 534L119 537M998 406L945 451M1060 536L976 554" stroke="#ffd94a" stroke-width="21"/>`,
  },
  space: {
    hint: 'космонавт в пустоте — тишина в ответ',
    sky: '#202337',
    art: `<defs><linearGradient id="p" x2="0.1" y2="1"><stop stop-color="#efd0ab"/><stop offset="0.35" stop-color="#e56d59"/><stop offset="1" stop-color="#46286b"/></linearGradient></defs>
      <circle cx="195" cy="795" r="423" fill="url(#p)" stroke="#ffdb9a" stroke-width="6"/>
      <ellipse cx="197" cy="715" rx="607" ry="104" transform="rotate(-25 197 715)" stroke="#edb9c1" stroke-width="33"/>
      <g fill="#fff9cd" stroke="none">${Array.from({ length: 46 }, (_, i) => `<circle cx="${59 + ((i * 443) % 985)}" cy="${238 + ((i * i * 33) % 582)}" r="${2 + (i % 5)}"/>`).join('')}</g>
      <path d="M596 300h39M616 280v39M987 609h30M1002 594v30" stroke-width="6" stroke="#fffdf5"/>
      <path d="M537 793C562 555 722 794 751 547" stroke="#cfacc7" stroke-width="9"/>
      <g transform="translate(812 487) rotate(32)" stroke-width="11" stroke="#121326">
      <path d="M-28 53L-53 125M20 58L35 124M-31 29L-108 -5M22 32L97 -11" stroke-width="47"/>
      <path d="M-28 53L-53 125M20 58L35 124M-31 29L-108 -5M22 32L97 -11" stroke="white" stroke-width="27"/>
      <rect x="-51" y="-9" width="101" height="97" rx="27" fill="#d1e4ef"/>
      <circle cy="-47" r="71" fill="#f1fbff"/><rect x="-46" y="-81" width="109" height="74" rx="33" fill="#ffba5d"/>
      <path d="M-23 -53l20 -12" stroke="white"/><path d="M-27 49h45" stroke="#698eaa"/></g>`,
  },
  fossil: {
    hint: 'музей динозавров — дождались через вечность',
    sky: '#4c4461',
    art: `<path d="M115 860L292 220H664L937 860Z" fill="#776276" stroke="none"/>
    <path d="M0 789H1080V860H0Z" fill="#302d47" stroke="none"/>
    <path d="M405 496V739M730 423V735" stroke="#342e40"/>
    <path d="M141 718H951V792H141Z" fill="#ac754d"/>
    <rect x="462" y="737" width="168" height="37" fill="#fcd888" stroke-width="7"/>
    <g stroke="#ffebbd" stroke-width="23">
      <path d="M82 363Q150 606 411 462Q569 391 652 500L729 383" stroke-dasharray="14 21"/>
      <path d="M390 469L314 541L359 639L301 678H389M460 458L415 543L506 642L485 675H578M597 477L655 551L716 542"/>
      <path d="M468 473Q448 509 509 547M511 469Q489 511 553 542M553 466Q548 508 599 533" stroke-width="14"/>
    </g>
    <g transform="rotate(8 790 380)" fill="#ffebbd" stroke-width="9">
      <path d="M667 387Q630 278 744 264L932 306L974 380L900 416L871 401L847 435L820 412L798 441L773 415L737 432Z"/>
      <path d="M693 438L840 480L869 461L943 461L895 517L735 504Z"/>
      <circle cx="740" cy="335" r="32" fill="#453852"/><path d="M897 359l-13 -14"/>
    </g>
    <path d="M130 585Q499 819 960 576" stroke="#e86458" stroke-width="24"/>
    <path d="M130 553V817M960 552V817" stroke="#fdbb66" stroke-width="18"/>
    <circle cx="130" cy="554" r="24" fill="#fdbb66"/><circle cx="960" cy="554" r="24" fill="#fdbb66"/>`,
  },
};
