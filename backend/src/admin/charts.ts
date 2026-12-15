// Figures and charts for the admin pages (src/admin/pages.ts), drawn on the server in HTML and CSS: stat tiles,
// meters, and a column chart of one series with its numbers as a table. No outside files: the pages' Content
// Security Policy allows only their own inline styles and scripts.
//
// Colours follow the dataviz reference palette: one series, so one hue (blue #257de0, 4.1:1 on the white card),
// the meter's track a lighter step of the same blue, gridlines and baseline in hairline greys. Text keeps the
// pages' own inks. Pointing at a column, or moving along the chart with the arrow keys, shows its day and value
// (CHART_SCRIPT); the table under each chart has every value without it.

import { escapeHtml } from '../html.ts';

const e = (value: unknown) => escapeHtml(String(value ?? ''));

/** The look the admin pages add to the shared one (page()'s `css`). */
export const ADMIN_CSS = `
  main.wide { min-width:0; }
  .tiles { display:grid; grid-template-columns:repeat(auto-fit, minmax(140px, 1fr)); gap:12px; }
  .tile { background:var(--white); border:1px solid var(--line); border-radius:16px; padding:14px 16px;
          display:flex; flex-direction:column; gap:2px; }
  .tile .label { font-size:14px; color:var(--muted); }
  .tile .value { font-size:28px; font-weight:600; color:var(--ink); line-height:1.2; }
  .tile .sub { font-size:13px; color:var(--muted); }
  td.num, th.num { text-align:right; font-variant-numeric:tabular-nums; }
  td.num, td > a, .nowrap { white-space:nowrap; }
  td .small { display:block; }
  .meter { display:flex; align-items:center; gap:8px; min-width:150px; }
  .meter .track { flex:1; min-width:60px; height:8px; border-radius:4px; background:#cce3fd; overflow:hidden; }
  .meter .fill { display:block; height:100%; border-radius:4px; background:#257de0; }
  .meter .fig { font-variant-numeric:tabular-nums; white-space:nowrap; }
  .charts { display:grid; grid-template-columns:repeat(auto-fit, minmax(min(340px, 100%), 1fr)); gap:24px; }
  .chart { margin:0; display:flex; flex-direction:column; gap:10px; position:relative; min-width:0; }
  .chart figcaption { display:flex; flex-direction:column; gap:2px; }
  .chart .title { font-weight:600; color:var(--ink); }
  .plot { position:relative; height:150px; margin:6px 0 0 44px; }
  .plot:focus-visible { outline:2px solid var(--primary); outline-offset:4px; border-radius:4px; }
  .gridline { position:absolute; left:0; right:0; height:0; border-top:1px solid #e7e7e7; }
  .gridline.base { border-top-color:#c2c2c2; }
  .gridline span { position:absolute; right:calc(100% + 8px); top:-9px; font-size:12px; color:var(--muted);
                   font-variant-numeric:tabular-nums; }
  .columns { position:absolute; inset:0; display:flex; align-items:flex-end; }
  .column { flex:1; height:100%; display:flex; align-items:flex-end; justify-content:center; }
  .column.on { background:rgba(37,125,224,.07); }
  .bar { width:60%; max-width:24px; background:#257de0; border-radius:4px 4px 0 0; }
  .column.on .bar { background:#519ced; }
  .xaxis { position:relative; height:18px; margin-left:44px; font-size:12px; color:var(--muted); }
  .xaxis span { position:absolute; top:0; transform:translateX(-50%); white-space:nowrap; }
  .xaxis span.end { right:0; transform:none; }
  .tip { position:absolute; z-index:1; pointer-events:none; background:var(--white); border:1px solid var(--line);
         border-radius:10px; padding:6px 10px; font-size:13px; color:var(--muted); white-space:nowrap;
         box-shadow:0 2px 10px rgba(31,41,51,.12); }
  .tip strong { display:block; font-size:15px; color:var(--ink); }
  .live { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
  details summary { cursor:pointer; color:var(--primary); font-size:14px; }
  details[open] summary { margin-bottom:8px; }
  .filters { display:flex; flex-wrap:wrap; gap:10px; align-items:flex-end; }
  .filters label { flex:1 1 150px; } .filters label:first-child { flex:2 1 220px; } .filters button { flex:0 0 auto; }
  .find > button { flex:0 0 auto; }
  .pages { display:flex; gap:16px; font-size:14px; }
  h3 { margin:0; font-size:16px; }
`;

/** A stat tile: what it counts, the number (already formatted), and a line under it. */
export function tile(label: string, value: string, sub = ''): string {
  return `<div class="tile"><span class="label">${e(label)}</span><span class="value">${e(value)}</span>${sub ? `<span class="sub">${e(sub)}</span>` : ''}</div>`;
}

/** A bar's width for `part` of `whole`, as CSS: 0% to 100%. */
export const share = (part: number, whole: number) => `${whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)).toFixed(1) : '0.0'}%`;

/** A meter: a bar for how much of `whole` `part` is, with `figure` (already formatted) beside it. */
export function meter(part: number, whole: number, figure: string): string {
  return `<div class="meter"><span class="track" aria-hidden="true"><span class="fill" style="width:${share(part, whole)}"></span></span><span class="fig">${e(figure)}</span></div>`;
}

/** Round values for a chart's axis, from 0 up to `max` or just over: steps of 1, 2 or 5 times a power of ten, whole numbers, at most 5 steps. */
export function ticks(max: number): number[] {
  if (!(max > 0)) return [0, 1];
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough) ?? 10 * power);
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
}

/** An axis number: in full under 10,000 (Indian grouping), else 10K, 25K. */
const tickText = (n: number) => (n >= 10_000 ? `${Number((n / 1000).toFixed(1))}K` : n.toLocaleString('en-IN'));

export type Column = {
  /** The column's name on the axis and in the readout: '15 Dec'. */
  label: string;
  value: number;
  /** What the readout says about the value: '3 new accounts'. */
  readout: string;
};

/**
 * A column chart of one series: a caption, the columns on a baseline with round values on the left, a few names
 * along the bottom (every 7th from the last, which ends at the right edge), and `table` (the same numbers, and
 * more) to open under it. With nothing above 0 it says `empty` instead of drawing.
 */
export function columnChart({ title, subtitle, columns, table, empty }: { title: string; subtitle: string; columns: Column[]; table: string; empty: string }): string {
  const caption = `<figcaption><span class="title">${e(title)}</span><span class="small">${e(subtitle)}</span></figcaption>`;
  const numbers = `<details><summary>Show the numbers</summary>${table}</details>`;
  if (!columns.some((c) => c.value > 0)) return `<figure class="chart">${caption}<p class="small">${e(empty)}</p>${numbers}</figure>`;
  const steps = ticks(Math.max(...columns.map((c) => c.value)));
  const top = steps[steps.length - 1];
  const at = (value: number) => `${((value / top) * 100).toFixed(2)}%`;
  const grid = steps
    .map((s) => `<div class="gridline${s === 0 ? ' base' : ''}" style="bottom:${at(s)}"><span>${e(tickText(s))}</span></div>`)
    .join('');
  const bars = columns
    .map(
      (c) =>
        `<div class="column" data-label="${e(c.label)}" data-value="${e(c.readout)}">${c.value > 0 ? `<div class="bar" style="height:${at(c.value)}"></div>` : ''}</div>`,
    )
    .join('');
  const n = columns.length;
  const names = columns
    .map((c, i) =>
      i === n - 1
        ? `<span class="end">${e(c.label)}</span>`
        : (n - 1 - i) % 7 === 0
          ? `<span style="left:${(((i + 0.5) / n) * 100).toFixed(2)}%">${e(c.label)}</span>`
          : '',
    )
    .join('');
  const help = `${title}. ${subtitle} Left and right arrow keys read each day; the table below has every value.`;
  return `<figure class="chart" data-chart>${caption}
  <div class="plot" tabindex="0" role="group" aria-label="${e(help)}">${grid}<div class="columns">${bars}</div></div>
  <div class="xaxis" aria-hidden="true">${names}</div>
  <div class="tip" hidden></div><div class="live" aria-live="polite"></div>
  ${numbers}</figure>`;
}

/**
 * The readout for every chart on a page: pointing at a column, or focusing the chart and pressing the arrow keys
 * (Home, End), shows that column's value and day just above its bar (or the baseline), lightens it, and says it
 * to a screen reader. Text goes in with textContent only.
 */
export const CHART_SCRIPT = `<script>
for (const figure of document.querySelectorAll('[data-chart]')) {
  const plot = figure.querySelector('.plot');
  const columns = [...figure.querySelectorAll('.column')];
  const tip = figure.querySelector('.tip');
  const live = figure.querySelector('.live');
  let at = -1;
  const show = (i) => {
    if (at >= 0) columns[at].classList.remove('on');
    at = i;
    const column = columns[i];
    column.classList.add('on');
    const value = document.createElement('strong');
    value.textContent = column.dataset.value;
    const label = document.createElement('span');
    label.textContent = column.dataset.label;
    tip.replaceChildren(value, label);
    tip.hidden = false;
    const box = figure.getBoundingClientRect();
    const place = column.getBoundingClientRect();
    const left = place.left - box.left + place.width / 2 - tip.offsetWidth / 2;
    tip.style.left = Math.min(Math.max(left, 0), box.width - tip.offsetWidth) + 'px';
    const bar = column.querySelector('.bar');
    const top = bar ? bar.getBoundingClientRect().top : place.bottom;
    tip.style.top = top - box.top - tip.offsetHeight - 8 + 'px';
    live.textContent = column.dataset.value + ', ' + column.dataset.label;
  };
  const hide = () => {
    if (at >= 0) columns[at].classList.remove('on');
    at = -1;
    tip.hidden = true;
  };
  columns.forEach((column, i) => column.addEventListener('pointerenter', () => show(i)));
  plot.addEventListener('pointerleave', () => { if (document.activeElement !== plot) hide(); });
  plot.addEventListener('focus', () => show(at >= 0 ? at : columns.length - 1));
  plot.addEventListener('blur', hide);
  plot.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') return hide();
    const last = columns.length - 1;
    const from = at >= 0 ? at : last;
    const next = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    show(Math.min(Math.max(next, 0), last));
  });
}
</script>`;
