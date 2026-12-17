// The admin pages' look (src/admin/pages.ts): a column on the left with StudyMeAI's logo, the pages and who is
// signed in, beside the page itself; StudyMeAI's blue, with its orange as the accent; light or dark as the computer
// is set. Everything is in the page itself (the style, the logo, the icons): the pages' Content Security Policy
// allows nothing from anywhere else, not even pictures, so the icons are drawn inline.
//
// Text keeps to inks that read at 4.5:1 or more on the surfaces they sit on, in both themes, and the AI ceiling's bar
// to 3:1 against its track. The plans' dots step through one blue from Starter to Pro Max (darker in the light theme,
// lighter in the dark one), Free in grey; the charts' and meters' colours are explained in charts.ts.

import { escapeHtml, htmlDocument } from '../html.ts';
import { CHART_CSS } from './charts.ts';

/** StudyMeAI's logo (mobile/assets/images/logo.svg), with rounded corners; decoration beside the name. */
export const LOGO = `<svg class="logo" viewBox="0 0 1254 1254" aria-hidden="true" focusable="false"><rect width="1254" height="1254" rx="270" fill="#2f6bd8"/><path d="M 270,975 271,974 274,975 284,971 308,965 329,961 376,956 427,956 483,962 520,970 565,986 591,1000 627,1027 651,1007 670,995 690,985 710,977 733,970 777,961 828,956 878,956 925,961 961,969 979,975 982,975 963,933 950,907 946,902 926,898 906,897 905,896 856,897 830,900 784,910 764,916 733,928 701,944 664,969 635,997 626,1008 613,992 599,978 582,964 546,941 515,926 476,912 434,902 395,897 348,896 320,899 310,901 304,904 Z M 330,467 330,640 336,662 347,682 364,700 376,709 381,711 543,814 559,823 563,827 583,840 602,856 603,855 603,722 599,704 591,689 583,680 573,672 555,660 553,660 457,596 452,594 439,584 437,584 399,558 394,556 372,540 357,526 347,513 335,488 Z M 863,374 852,371 837,371 822,376 692,459 610,513 588,529 598,539 675,596 690,611 704,632 709,646 712,660 712,687 713,688 713,703 712,704 712,726 713,727 712,735 713,788 712,794 713,802 712,806 713,811 875,711 890,699 901,687 912,670 916,660 921,638 921,449 920,443 913,421 897,397 882,384 Z M 881,480 886,494 886,505 884,512 880,520 869,531 864,534 854,537 842,537 832,534 822,527 818,528 810,534 798,540 770,558 771,561 770,574 766,583 760,591 754,596 741,602 725,602 719,600 710,595 700,584 695,571 695,557 701,543 712,532 727,526 737,526 748,529 755,533 760,538 762,538 810,508 810,493 811,488 816,478 827,467 841,461 855,461 869,467 Z" fill="#f08a24" fill-rule="evenodd"/><path d="M 256,880 306,868 357,863 377,863 378,864 396,864 415,866 444,871 470,878 494,886 533,904 559,920 588,943 617,973 626,986 644,963 664,943 696,918 735,896 764,884 789,876 814,870 846,865 895,863 945,868 995,880 974,841 974,839 939,777 931,774 914,772 876,773 836,781 792,797 749,820 709,849 672,885 645,920 626,953 611,926 584,890 559,864 528,838 490,813 461,798 434,787 399,777 363,772 336,772 313,776 291,813 Z M 880,480 873,472 865,466 852,462 844,462 836,464 825,470 816,480 812,488 811,494 812,507 809,510 772,532 766,537 760,539 753,533 742,528 724,528 713,533 702,544 696,559 696,571 702,585 709,593 726,601 740,601 747,599 748,597 755,594 765,583 769,572 769,558 778,551 806,535 814,529 822,526 833,533 844,536 858,535 867,531 877,522 883,511 885,504 885,495 Z M 645,208 619,209 606,213 596,218 378,359 359,377 345,397 335,420 330,447 330,464 332,467 334,481 340,497 352,518 370,537 387,550 409,563 425,575 427,575 572,670 582,678 595,693 600,703 604,719 604,855 603,857 626,882 636,870 661,845 683,828 683,672 680,658 669,636 658,623 650,616 475,492 462,479 459,474 455,462 456,445 464,430 480,415 590,345 605,338 621,336 632,338 642,342 726,401 815,344 833,334 681,224 660,212 Z" fill="#ffffff" fill-rule="evenodd"/></svg>`;

const ICONS = {
  overview:
    '<rect x="3.5" y="3.5" width="7" height="8" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="5" rx="1.5"/><rect x="13.5" y="11.5" width="7" height="9" rx="1.5"/><rect x="3.5" y="14.5" width="7" height="6" rx="1.5"/>',
  accounts:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.5-3.5 3.1-5.5 6.5-5.5s6 2 6.5 5.5"/><path d="M15.5 4.7a3.5 3.5 0 0 1 0 6.6"/><path d="M18 14.9c1.8.9 3 2.6 3.4 5.1"/>',
  activity: '<path d="M3 12h3.5L9 5l4 14 2.5-7H21"/>',
  sparkles: '<path d="m12 4 1.6 4.4L18 10l-4.4 1.6L12 16l-1.6-4.4L6 10l4.4-1.6z"/><path d="m18.5 15.5.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  card: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 9.5h19"/><path d="M6.5 15H10"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  tag: '<path d="M3.5 12.6V5A1.5 1.5 0 0 1 5 3.5h7.6a1.5 1.5 0 0 1 1 .4l6.6 6.6a1.5 1.5 0 0 1 0 2.1l-7.6 7.6a1.5 1.5 0 0 1-2.1 0l-6.6-6.6a1.5 1.5 0 0 1-.4-1Z"/><circle cx="8.5" cy="8.5" r="1.5"/>',
  gift: '<rect x="3.5" y="8" width="17" height="4" rx="1"/><path d="M5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7"/><path d="M12 8v12.5"/><path d="M12 8C10.5 4.5 7 4.3 7 6.3 7 7.5 8.6 8 12 8Zm0 0c1.5-3.5 5-3.7 5-1.7 0 1.2-1.6 1.7-5 1.7Z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5c.7-3.8 3.6-6 7.5-6s6.8 2.2 7.5 6"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  signOut: '<path d="M9.5 20.5H6A2.5 2.5 0 0 1 3.5 18V6A2.5 2.5 0 0 1 6 3.5h3.5"/><path d="m15.5 16.5 4.5-4.5-4.5-4.5"/><path d="M20 12H9.5"/>',
  alert: '<path d="M10.3 4.2 2.8 17.5a2 2 0 0 0 1.7 3h15a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z"/><path d="M12 9.5v4"/><path d="M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><path d="M12 7.8h.01"/>',
  check: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.2 2.4 2.4 4.6-5"/>',
  back: '<path d="M19 12H5"/><path d="m11 18-6-6 6-6"/>',
  gauge: '<path d="M4.2 17.5a8.5 8.5 0 1 1 15.6 0"/><path d="m12 13.5 3.5-3.5"/>',
  coin: '<circle cx="12" cy="12" r="8.5"/><path d="M14.8 9.4c-.5-.9-1.6-1.5-2.8-1.5-1.6 0-2.8.8-2.8 2 0 2.9 5.8 1.4 5.8 4.3 0 1.2-1.3 2-3 2-1.3 0-2.5-.6-3-1.6"/><path d="M12 6.2v1.6m0 8.4v1.6"/>',
  edit: '<path d="M4 20h4.5L19.3 9.2a2.9 2.9 0 0 0-4.1-4.1L4.4 15.9Z"/><path d="m13.6 6.6 4 4"/>',
  storage: '<ellipse cx="12" cy="6" rx="7.5" ry="2.5"/><path d="M4.5 6v12c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5V6"/><path d="M4.5 12c0 1.4 3.4 2.5 7.5 2.5s7.5-1.1 7.5-2.5"/>',
} as const;

export type IconName = keyof typeof ICONS;

/** An icon, drawn in the text colour; decoration only (the words beside it say what it means). */
export const icon = (name: IconName) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;

/** A round badge with someone's first letter, put in by the style (data-initial), so it is never part of the text. */
export const avatar = (name: string, email: string, size = '') =>
  `<span class="avatar${size ? ` ${size}` : ''}" data-initial="${escapeHtml(([...(name.trim() || email.trim())][0] ?? '?').toUpperCase())}" aria-hidden="true"></span>`;

const THEME_COLOR = `<meta name="theme-color" content="#0e1830" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#070b12" media="(prefers-color-scheme: dark)">
`;

/** An admin page: `body` is what goes in <body> (the frame from pages.ts, or a page of its own like signing in). */
export function adminDocument(title: string, body: string, bodyClass = ''): string {
  return htmlDocument(title, ADMIN_CSS, `<body${bodyClass ? ` class="${bodyClass}"` : ''}>\n${body}\n</body>`, THEME_COLOR);
}

/** The admin pages' style: colours by theme, the frame, cards, tables, forms, then the figures (charts.ts). */
export const ADMIN_CSS = `
:root {
  color-scheme:light dark;
  --page:#f4f6fa; --card:#ffffff; --raised:#f7f9fc; --hover:#f2f6fc; --line:#e3e8ef; --line-strong:#cdd5e0;
  --ink:#101a2c; --text:#2a3445; --muted:#5b6678; --faint:#8b95a5;
  --link:#2f6bd8; --primary:#2f6bd8; --primary-hover:#2459bd; --primary-soft:#eaf0fc; --primary-ink:#2357b8;
  --ring:rgba(47,107,216,.3); --accent:#f08a24; --glow:rgba(47,107,216,.16);
  --good:#16794a; --good-soft:#e7f6ee;
  --warn:#8a5a00; --warn-soft:#fff5db; --warn-fill:#b36f00; --warn-track:#fbe3a6;
  --bad:#c42f2f; --bad-soft:#fdeeee; --bad-fill:#dc3b3b; --bad-track:#f6caca;
  --series:#257de0; --series-hover:#519ced; --series-wash:rgba(37,125,224,.08); --track:#cce3fd;
  --grid:#e7ebf1; --axis:#c2c9d4;
  --side:#0e1830; --side-raised:rgba(255,255,255,.05); --side-active:rgba(255,255,255,.1); --side-line:rgba(255,255,255,.08);
  --side-ink:#c8d2e5; --side-muted:#8593b3;
  --tag:#ffb35c; --tag-soft:rgba(240,138,36,.16);
  --shadow:0 1px 2px rgba(16,24,40,.04), 0 1px 3px rgba(16,24,40,.06);
  --shadow-lg:0 16px 36px -12px rgba(16,24,40,.28), 0 2px 6px rgba(16,24,40,.08);
  --tier-free:#c3cad5; --tier-starter:#84b9f3; --tier-plus:#338ced; --tier-pro:#1b64be; --tier-pro-max:#0e3d7e;
}
@media (prefers-color-scheme: dark) {
  :root {
    --page:#0a0e15; --card:#111824; --raised:#151d2a; --hover:#182131; --line:#222c3b; --line-strong:#323e51;
    --ink:#eef2f8; --text:#d0d7e2; --muted:#98a3b5; --faint:#6c788c;
    --link:#8cb0f5; --primary:#2f6bd8; --primary-hover:#3b78e4; --primary-soft:#182641; --primary-ink:#a8c3f7;
    --ring:rgba(140,176,245,.35); --glow:rgba(47,107,216,.22);
    --good:#5fcf8b; --good-soft:#10261b;
    --warn:#f3c25a; --warn-soft:#2a2111; --warn-fill:#f2b02e; --warn-track:#4a3712;
    --bad:#f38b8b; --bad-soft:#2c1517; --bad-fill:#ec5a5a; --bad-track:#4d1f22;
    --series:#338ced; --series-hover:#6aabf1; --series-wash:rgba(51,140,237,.12); --track:#0e3d7e;
    --grid:#1f2836; --axis:#3a4557;
    --side:#070b12; --side-raised:rgba(255,255,255,.04); --side-active:rgba(255,255,255,.08); --side-line:rgba(255,255,255,.07);
    --shadow:0 1px 2px rgba(0,0,0,.4);
    --shadow-lg:0 18px 40px -12px rgba(0,0,0,.75), 0 0 0 1px rgba(255,255,255,.04);
    --tier-free:#4b5567; --tier-starter:#1757ac; --tier-plus:#2370cd; --tier-pro:#519ced; --tier-pro-max:#9dc8f7;
  }
}
* { box-sizing:border-box; }
html { -webkit-text-size-adjust:100%; text-size-adjust:100%; }
body { margin:0; min-height:100vh; background:var(--page); color:var(--text);
       font:14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
       -webkit-font-smoothing:antialiased; -moz-osx-font-smoothing:grayscale; }
a { color:var(--link); text-decoration:none; }
a:hover { text-decoration:underline; text-underline-offset:2px; }
:focus-visible { outline:2px solid var(--link); outline-offset:2px; }
h1 { margin:0; color:var(--ink); font-size:26px; line-height:1.2; font-weight:700; letter-spacing:-.02em; overflow-wrap:anywhere; }
h2 { margin:0; color:var(--ink); font-size:15.5px; line-height:1.35; font-weight:650; letter-spacing:-.01em; }
h3 { margin:0; color:var(--ink); font-size:14px; font-weight:600; }
p { margin:0; }
strong { color:var(--ink); font-weight:600; }
code { font:12.5px/1.4 ui-monospace, "Cascadia Mono", "SF Mono", Consolas, monospace; color:var(--text); background:var(--raised);
       border:1px solid var(--line); border-radius:6px; padding:1px 6px; overflow-wrap:anywhere; }
.small { font-size:13px; color:var(--muted); }
.nowrap { white-space:nowrap; }
.prose { display:block; min-width:10em; }
.sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
.icon { width:18px; height:18px; flex:none; }
.skip { position:absolute; left:12px; top:-60px; z-index:50; padding:8px 14px; border-radius:10px; background:var(--card);
        color:var(--ink); box-shadow:var(--shadow-lg); }
.skip:focus { top:12px; }

.app { display:grid; grid-template-columns:248px minmax(0, 1fr); min-height:100vh; }
.side { position:sticky; top:0; height:100vh; overflow-y:auto; display:flex; flex-direction:column; gap:22px;
        padding:18px 14px 14px; background:var(--side); color:var(--side-ink); border-right:1px solid var(--side-line);
        --tier-free:#4b5567; --tier-starter:#1757ac; --tier-plus:#2370cd; --tier-pro:#519ced; --tier-pro-max:#9dc8f7; }
.brand { display:flex; align-items:center; gap:10px; padding:4px 8px; color:#fff; font-size:16px; font-weight:700; letter-spacing:-.01em; }
.brand:hover { text-decoration:none; }
.logo { width:32px; height:32px; flex:none; }
.tag { font-size:11px; font-weight:650; letter-spacing:.02em; padding:2px 8px; border-radius:999px; background:var(--tag-soft); color:var(--tag); }
.menu { display:flex; flex-direction:column; gap:2px; }
.menu a { position:relative; display:flex; align-items:center; gap:10px; padding:8px 10px; border-radius:9px; color:var(--side-ink); font-weight:500; }
.menu a:hover { background:var(--side-raised); color:#fff; text-decoration:none; }
.menu a[aria-current="page"] { background:var(--side-active); color:#fff; font-weight:600; }
.menu a[aria-current="page"]::before { content:""; position:absolute; left:-14px; top:9px; bottom:9px; width:3px;
                                       border-radius:0 3px 3px 0; background:var(--accent); }
.menu .icon { color:var(--side-muted); }
.menu a:hover .icon { color:#fff; }
.menu a[aria-current="page"] .icon { color:var(--accent); }
.menu .dot { margin:0 5px; }
.menu-label { margin:18px 10px 6px; font-size:11px; font-weight:650; letter-spacing:.08em; text-transform:uppercase; color:var(--side-muted); }
.me { margin-top:auto; display:grid; grid-template-columns:auto minmax(0, 1fr); align-items:center; gap:10px; padding:12px;
      border-radius:12px; background:var(--side-raised); border:1px solid var(--side-line); }
.me .avatar { background:rgba(255,255,255,.1); color:#fff; }
.me-who { min-width:0; font-size:12px; line-height:1.35; color:var(--side-muted); }
.me-who strong { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:#fff; font-size:13px; }
.me button { grid-column:1 / -1; min-height:34px; padding:6px 10px; font-size:13px; background:transparent; color:var(--side-ink);
             border-color:var(--side-line); }
.me button:hover { background:var(--side-active); color:#fff; }
.content { min-width:0; padding:28px 36px 64px; }
.page { max-width:1320px; margin:0 auto; display:flex; flex-direction:column; gap:20px; }

.head { display:flex; flex-wrap:wrap; align-items:flex-end; justify-content:space-between; gap:16px 28px; }
.titles { display:flex; flex-direction:column; gap:6px; min-width:0; }
.eyebrow { display:flex; align-items:center; gap:6px; font-size:12.5px; font-weight:600; color:var(--muted); }
.eyebrow a { display:inline-flex; align-items:center; gap:6px; color:var(--muted); }
.eyebrow a:hover { color:var(--link); text-decoration:none; }
.eyebrow .icon { width:15px; height:15px; }
.lede { color:var(--muted); }
.search { position:relative; display:flex; gap:8px; width:min(100%, 400px); }
.search > .icon { position:absolute; left:12px; top:11px; color:var(--faint); pointer-events:none; }
.search input { flex:1; padding-left:38px; }

.card { min-width:0; display:flex; flex-direction:column; gap:14px; padding:20px; background:var(--card);
        border:1px solid var(--line); border-radius:14px; box-shadow:var(--shadow); }
.card-head { display:flex; flex-direction:column; gap:4px; }
.card-head > p:not(.small) { color:var(--text); }
.card-head .small { max-width:110ch; }
.split { display:grid; grid-template-columns:minmax(0, 3fr) minmax(0, 2fr); gap:20px; align-items:start; }
.scroll { overflow-x:auto; }
.card > .scroll, .card > details > .scroll { margin:0 -20px; }
.card > .scroll:last-child { margin-bottom:-6px; }
table { width:100%; border-collapse:separate; border-spacing:0; font-size:13.5px; }
th, td { padding:11px 12px; text-align:left; vertical-align:top; }
thead th { background:var(--raised); color:var(--muted); font-size:12px; font-weight:600; line-height:1.35; vertical-align:bottom;
           border-top:1px solid var(--line); border-bottom:1px solid var(--line); }
tbody td { border-bottom:1px solid var(--line); }
tbody tr:last-child td { border-bottom:0; }
tbody tr:hover td { background:var(--hover); }
.card .scroll th:first-child, .card .scroll td:first-child { padding-left:20px; }
.card .scroll th:last-child, .card .scroll td:last-child { padding-right:20px; }
.scroll th:first-child, .scroll td:first-child { position:sticky; left:0; z-index:1; background:var(--card); }
.scroll thead th:first-child { background:var(--raised); }
.scroll tbody tr:hover td:first-child { background:var(--hover); }
td.num, th.num, table.nums td:not(:first-child), table.nums th:not(:first-child) { text-align:right; font-variant-numeric:tabular-nums; }
td.num, td > a { white-space:nowrap; }
td .small { display:block; margin-top:2px; }
table.figures { min-width:640px; }
table.figures thead th { background:none; border-top:0; border-bottom:0; padding-top:0; padding-bottom:2px; font-weight:500; }
table.figures tbody td { padding-top:2px; padding-bottom:2px; font-size:24px; line-height:1.3; font-weight:650; letter-spacing:-.015em;
                         color:var(--ink); white-space:nowrap; }
table.figures th + th, table.figures td + td { border-left:1px solid var(--line); }
table.figures tbody tr:hover td { background:none; }
.scroll table.figures th:first-child, .scroll table.figures td:first-child { position:static; background:none; }
.empty { padding:18px; border:1px dashed var(--line-strong); border-radius:12px; text-align:center; }
details summary { display:inline-flex; align-items:center; gap:8px; cursor:pointer; list-style:none; color:var(--link); font-size:13px; font-weight:600; }
details summary::-webkit-details-marker { display:none; }
details summary::before { content:""; width:6px; height:6px; margin-left:2px; border-right:2px solid currentColor;
                          border-bottom:2px solid currentColor; transform:rotate(-45deg); transition:transform .15s; }
details[open] summary::before { transform:rotate(45deg); }
details[open] summary { margin-bottom:12px; }

.who { display:flex; align-items:center; gap:12px; }
.who a { white-space:nowrap; font-weight:500; }
.avatar { width:32px; height:32px; flex:none; display:grid; place-items:center; border-radius:50%; background:var(--primary-soft);
          color:var(--primary-ink); font-size:13px; font-weight:650; }
.avatar::before { content:attr(data-initial); }
.avatar.lg { width:56px; height:56px; font-size:22px; }
.plan { display:inline-flex; align-items:center; gap:8px; vertical-align:top; color:var(--ink); font-weight:500; white-space:nowrap; }
.dot { display:inline-block; width:8px; height:8px; flex:none; border-radius:50%; background:var(--tier-free); }
.dot.starter { background:var(--tier-starter); }
.dot.plus { background:var(--tier-plus); }
.dot.pro { background:var(--tier-pro); }
.dot.pro_max { background:var(--tier-pro-max); }
.badge { display:inline-flex; align-items:center; padding:1px 9px; border-radius:999px; font-size:12px; font-weight:600; line-height:20px;
         white-space:nowrap; background:var(--raised); color:var(--muted); border:1px solid var(--line); }
.badge.good { background:var(--good-soft); color:var(--good); border-color:transparent; }
.badge.warn { background:var(--warn-soft); color:var(--warn); border-color:transparent; }
.badge.bad { background:var(--bad-soft); color:var(--bad); border-color:transparent; }
.badge.info { background:var(--primary-soft); color:var(--primary-ink); border-color:transparent; }
.profile { flex-direction:row; flex-wrap:wrap; align-items:center; gap:18px; }
.profile-main { flex:1 1 320px; min-width:0; display:flex; flex-direction:column; gap:6px; }
.facts { display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; color:var(--muted); }

label { display:flex; flex-direction:column; gap:6px; font-size:13px; font-weight:600; color:var(--ink); }
label .small { font-weight:400; }
input, select, textarea { font:inherit; font-size:14px; color:var(--ink); background:var(--card); border:1px solid var(--line-strong);
                          border-radius:10px; padding:8px 12px; min-height:40px; min-width:0; box-shadow:0 1px 2px rgba(16,24,40,.04);
                          transition:border-color .15s, box-shadow .15s; }
textarea { min-height:76px; resize:vertical; line-height:1.45; }
input::placeholder, textarea::placeholder { color:var(--faint); }
input:focus, select:focus, textarea:focus { outline:none; border-color:var(--primary); box-shadow:0 0 0 3px var(--ring); }
input[type="checkbox"] { width:16px; height:16px; min-height:0; margin:0; padding:0; flex:none; box-shadow:none; accent-color:var(--primary); }
.check { flex-direction:row; align-items:center; gap:10px; font-weight:500; color:var(--text); }
.stack { display:flex; flex-direction:column; gap:16px; }
.grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(210px, 1fr)); gap:16px; }
.group { margin:0; padding:12px 16px 14px; border:1px solid var(--line); border-radius:12px; display:flex; flex-wrap:wrap; gap:10px 24px; }
.group legend { padding:0 6px; font-size:12.5px; font-weight:600; color:var(--muted); }
.row { display:flex; align-items:center; gap:8px; }
.row input { flex:1; min-width:140px; }
.filters { display:flex; flex-wrap:wrap; align-items:flex-end; gap:12px; }
.filters label { flex:1 1 160px; }
.filters label:first-child { flex:2 1 240px; }
.filters button { flex:0 0 auto; }
.pages { display:flex; gap:8px; }
.pages a { padding:7px 14px; border:1px solid var(--line-strong); border-radius:10px; background:var(--card); color:var(--ink);
           font-size:13px; font-weight:600; box-shadow:0 1px 2px rgba(16,24,40,.05); }
.pages a:hover { background:var(--raised); text-decoration:none; }

button { font:inherit; font-size:14px; font-weight:600; line-height:20px; display:inline-flex; align-items:center; justify-content:center;
         gap:8px; min-height:40px; padding:9px 16px; border:1px solid transparent; border-radius:10px; cursor:pointer;
         transition:background-color .15s, border-color .15s, box-shadow .15s, color .15s; }
button:disabled { opacity:.6; cursor:default; }
button:focus-visible { outline:none; box-shadow:0 0 0 3px var(--ring); }
.primary { background:var(--primary); color:#fff; box-shadow:0 1px 2px rgba(16,24,40,.15), inset 0 1px 0 rgba(255,255,255,.14); }
.primary:hover:not(:disabled) { background:var(--primary-hover); }
.secondary { background:var(--card); color:var(--ink); border-color:var(--line-strong); box-shadow:0 1px 2px rgba(16,24,40,.05); }
.secondary:hover:not(:disabled) { background:var(--raised); }
.link { min-height:0; padding:4px 6px; background:none; color:var(--link); }
.stack > button { align-self:flex-start; }

.notice, .error { display:flex; align-items:flex-start; gap:10px; padding:12px 14px; border-radius:12px; font-weight:500; }
.notice { background:var(--good-soft); color:var(--good); }
.error { background:var(--bad-soft); color:var(--bad); }
.notice .icon, .error .icon { margin-top:1px; }
.error:empty { position:absolute; padding:0; }
.ceiling { display:flex; flex-wrap:wrap; align-items:center; gap:10px 14px; padding:12px 16px; background:var(--card);
           border:1px solid var(--line); border-radius:12px; box-shadow:var(--shadow); }
.ceiling > .icon { color:var(--link); }
.ceiling-text { flex:1 1 240px; min-width:0; }
.ceiling-text p, .ceiling-text p.small, .ceiling-text p.error { display:block; padding:0; background:none; border-radius:0;
                                                                 font-size:13.5px; font-weight:400; color:var(--text); }
.ceiling > .track { flex:0 1 220px; }
.ceiling.warn { background:var(--warn-soft); border-color:transparent; }
.ceiling.warn > .icon { color:var(--warn); }
.ceiling.warn .track { background:var(--warn-track); }
.ceiling.warn .fill { background:var(--warn-fill); }
.ceiling.bad { background:var(--bad-soft); border-color:transparent; }
.ceiling.bad > .icon { color:var(--bad); }
.ceiling.bad .track { background:var(--bad-track); }
.ceiling.bad .fill { background:var(--bad-fill); }
.ceiling.warn .ceiling-text p, .ceiling.bad .ceiling-text p { color:var(--ink); }

body.auth { display:grid; place-items:center; padding:40px 16px; background:radial-gradient(1000px 420px at 50% -120px, var(--glow), transparent 70%), var(--page); }
.auth-main { width:100%; max-width:400px; display:flex; flex-direction:column; gap:22px; }
.auth-brand { display:flex; align-items:center; gap:10px; color:var(--ink); font-size:17px; font-weight:700; letter-spacing:-.01em; }
.auth-brand .logo { width:36px; height:36px; }
.auth .tag { background:rgba(240,138,36,.14); color:#a14e0a; }
.auth .card { padding:24px; gap:16px; box-shadow:var(--shadow-lg); }
.or { display:flex; align-items:center; gap:12px; color:var(--muted); font-size:13px; }
.or::before, .or::after { content:""; flex:1; height:1px; background:var(--line); }
.password { position:relative; display:flex; }
.password input { flex:1; padding-right:72px; }
.toggle { position:absolute; right:5px; top:50%; transform:translateY(-50%); min-height:0; padding:5px 10px; background:none;
          color:var(--link); font-size:13px; }
@media (prefers-color-scheme: dark) { .auth .tag { color:var(--tag); } }

@media (max-width:1023px) {
  .app { display:block; }
  .side { position:static; height:auto; overflow:visible; flex-direction:row; flex-wrap:wrap; align-items:center; gap:10px 12px;
          padding:12px 16px 0; border-right:0; border-bottom:1px solid var(--side-line); }
  .menu { order:3; flex:1 0 100%; flex-direction:row; gap:2px; overflow-x:auto; scrollbar-width:none; margin:0 -16px; padding:2px 16px 0; }
  .menu::-webkit-scrollbar { display:none; }
  .menu a { flex:none; padding:9px 10px 12px; border-radius:9px 9px 0 0; }
  .menu a[aria-current="page"] { background:none; }
  .menu a[aria-current="page"]::before { left:10px; right:10px; top:auto; bottom:0; width:auto; height:3px; border-radius:3px 3px 0 0; }
  .menu-label { display:none; }
  .me { margin:0 0 0 auto; padding:0; border:0; background:none; display:flex; }
  .me .avatar, .me-who { display:none; }
  .content { padding:22px 16px 48px; }
  .split { grid-template-columns:minmax(0, 1fr); }
}
@media (max-width:640px) {
  h1 { font-size:22px; }
  .card { padding:16px; }
  .card > .scroll, .card > details > .scroll { margin:0 -16px; }
  .card .scroll th:first-child, .card .scroll td:first-child { padding-left:16px; }
  .card .scroll th:last-child, .card .scroll td:last-child { padding-right:16px; }
  .tiles { gap:12px; }
  .tile { padding:14px; }
  .tile .value { font-size:24px; }
  .tile-icon { width:32px; height:32px; }
  .ceiling > .track { flex:1 0 100%; }
  .scroll td:first-child { min-width:7.5em; }
  .meter { min-width:104px; }
}
@media (prefers-reduced-motion: reduce) { * { transition:none !important; } }
${CHART_CSS}`;
