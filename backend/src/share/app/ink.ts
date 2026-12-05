// Copied from mobile/src/lib/ink.ts by scripts/copy-app-files.ts. Don't change it here: change
// the app's file, then run npm run share:copy.
// Handwritten notes: what was drawn with a finger or a digital pen, and turning it into a
// picture. A handwritten note keeps its drawing in the note's `body` as JSON (see `Ink`),
// so it is saved and synced like any other note.
//
// Points are in page units: the page is always PAGE_WIDTH wide, whatever the screen, so a
// note written on a phone looks the same on a tablet or the web.

import { getStroke } from 'perfect-freehand';

import { utf8ToBase64 } from './svg.ts';

export const PAGE_WIDTH = 1000;
/** A new page is about A4-shaped. */
export const PAGE_HEIGHT = 1414;
/** "More space" adds this much to the bottom of the page. */
export const MORE_SPACE = 700;
/** A page can't get longer than this. */
export const MAX_PAGE_HEIGHT = PAGE_HEIGHT * 8;
/**
 * The most a drawing may take up once saved. Notes sync in batches, so a huge one would
 * slow every sync; this is many pages of dense writing.
 */
export const MAX_INK_LENGTH = 400_000;

export type Paper = 'lined' | 'grid' | 'dotted' | 'plain';

/** One line drawn without lifting the pen. `p` is x, y, x, y, … in page units. */
export type Stroke = {
  /** Colour, e.g. "#1f2933". */
  c: string;
  /** Width in page units. */
  w: number;
  /** 1 = highlighter (see-through, drawn under the ink). */
  h?: 1;
  p: number[];
  /**
   * How hard a digital pen pressed at each point, 1–100 (one per x, y pair). Only lines drawn
   * with a pen that reports pressure have it; others get thicker and thinner with speed.
   */
  f?: number[];
};

export type Ink = { v: 1; paper: Paper; height: number; strokes: Stroke[] };

export const emptyInk = (paper: Paper = 'lined'): Ink => ({ v: 1, paper, height: PAGE_HEIGHT, strokes: [] });

const PAPERS: Paper[] = ['lined', 'grid', 'dotted', 'plain'];
const HEX = /^#[0-9a-f]{6}$/i;

/** Reads one page of a handwritten note's body. Anything that isn't a drawing gives an empty page. */
export function parseInk(body: string): Ink {
  return parseSheets(body)[0];
}

/** A handwritten note (or a heading's notes) can have this many pages. */
export const MAX_SHEETS = 20;

/**
 * Reads every page. One page is saved as a plain drawing (`Ink`); more as { v: 2, sheets: [...] }.
 * There is always at least one page.
 */
export function parseSheets(body: string): Ink[] {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return [emptyInk()];
  }
  const sheets = (value as { sheets?: unknown } | null)?.sheets;
  if (Array.isArray(sheets)) {
    const pages = sheets.slice(0, MAX_SHEETS).map(inkFrom);
    return pages.length > 0 ? pages : [emptyInk()];
  }
  return [inkFrom(value)];
}

/** Saves the pages: a single page as a plain drawing, so older versions of the app still read it. */
export function serializeSheets(sheets: Ink[]): string {
  return sheets.length === 1 ? serializeInk(sheets[0]) : JSON.stringify({ v: 2, sheets });
}

export const sheetsHaveInk = (sheets: Ink[]) => sheets.some(hasInk);

function inkFrom(value: unknown): Ink {
  if (!value || typeof value !== 'object') return emptyInk();
  const raw = value as { paper?: unknown; height?: unknown; strokes?: unknown };
  const paper = PAPERS.includes(raw.paper as Paper) ? (raw.paper as Paper) : 'lined';
  const height =
    typeof raw.height === 'number' && raw.height > 0 ? Math.min(MAX_PAGE_HEIGHT, Math.max(PAGE_HEIGHT, raw.height)) : PAGE_HEIGHT;
  const strokes: Stroke[] = [];
  for (const s of Array.isArray(raw.strokes) ? raw.strokes : []) {
    if (!s || typeof s !== 'object') continue;
    const { c, w, h, p, f } = s as Record<string, unknown>;
    if (!Array.isArray(p) || p.length < 2) continue;
    const points = p.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
    if (points.length < 2 || points.length % 2 !== 0) continue;
    const pressures =
      h !== 1 && Array.isArray(f) && f.length === points.length / 2 && f.every((n) => typeof n === 'number' && Number.isFinite(n))
        ? (f as number[]).map((n) => Math.min(100, Math.max(1, Math.round(n))))
        : null;
    strokes.push({
      c: typeof c === 'string' && HEX.test(c) ? c : '#1f2933',
      w: typeof w === 'number' && w > 0 && w <= 100 ? w : 5,
      ...(h === 1 ? { h: 1 as const } : {}),
      p: points,
      ...(pressures ? { f: pressures } : {}),
    });
  }
  return { v: 1, paper, height, strokes };
}

export function serializeInk(ink: Ink): string {
  return JSON.stringify(ink);
}

export const hasInk = (ink: Ink) => ink.strokes.length > 0;

/** A handwritten note's body has nothing drawn on any page. */
export function isBlankInk(body: string): boolean {
  return !sheetsHaveInk(parseSheets(body));
}

/** How far down anything is drawn, so a page isn't made shorter than its writing. */
export function lowestPoint(ink: Ink): number {
  let lowest = 0;
  for (const s of ink.strokes) {
    for (let i = 1; i < s.p.length; i += 2) lowest = Math.max(lowest, s.p[i] + s.w / 2);
  }
  return lowest;
}

// --- Erasing --------------------------------------------------------------------

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Whether the eraser at (x, y), `radius` wide, touches the stroke. */
export function strokeHit(stroke: Stroke, x: number, y: number, radius: number): boolean {
  const reach = radius + stroke.w / 2;
  const p = stroke.p;
  if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) <= reach;
  for (let i = 0; i + 3 < p.length; i += 2) {
    if (distanceToSegment(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= reach) return true;
  }
  return false;
}

/** Where a segment from a to b goes into and comes out of a circle (0 = a, 1 = b), or null. */
function circleSpan(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, r: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const fx = ax - cx;
  const fy = ay - cy;
  const a = dx * dx + dy * dy;
  const c = fx * fx + fy * fy - r * r;
  if (a === 0) return c <= 0 ? ([0, 1] as const) : null;
  const b = 2 * (fx * dx + fy * dy);
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const root = Math.sqrt(disc);
  const t1 = (-b - root) / (2 * a);
  const t2 = (-b + root) / (2 * a);
  if (t2 < 0 || t1 > 1) return null;
  return [Math.max(0, t1), Math.min(1, t2)] as const;
}

/**
 * Rubs out only the part of a line under the eraser at (x, y), `radius` wide, which can leave
 * it in pieces. Gives null when the eraser doesn't touch it, and [] when all of it goes.
 */
export function eraseFromStroke(stroke: Stroke, x: number, y: number, radius: number): Stroke[] | null {
  if (!strokeHit(stroke, x, y, radius)) return null;
  const { p, f } = stroke;
  if (p.length === 2) return [];
  const reach = radius + stroke.w / 2;
  const pressure = (i: number) => f?.[i / 2] ?? 50;
  const pieces: { p: number[]; f: number[] }[] = [];
  let piece: { p: number[]; f: number[] } = { p: [], f: [] };
  const add = (px: number, py: number, pf: number) => {
    const n = piece.p.length;
    if (n >= 2 && piece.p[n - 2] === px && piece.p[n - 1] === py) return;
    piece.p.push(px, py);
    piece.f.push(pf);
  };
  const end = () => {
    if (piece.p.length >= 4) pieces.push(piece);
    piece = { p: [], f: [] };
  };
  if (Math.hypot(p[0] - x, p[1] - y) > reach) add(p[0], p[1], pressure(0));
  for (let i = 0; i + 3 < p.length; i += 2) {
    const [ax, ay, bx, by] = [p[i], p[i + 1], p[i + 2], p[i + 3]];
    const span = circleSpan(ax, ay, bx, by, x, y, reach);
    if (!span) {
      add(bx, by, pressure(i + 2));
      continue;
    }
    const along = (t: number) =>
      [
        Math.round(ax + (bx - ax) * t),
        Math.round(ay + (by - ay) * t),
        Math.round(pressure(i) + (pressure(i + 2) - pressure(i)) * t),
      ] as const;
    if (span[0] > 0) add(...along(span[0]));
    end();
    if (span[1] < 1) {
      add(...along(span[1]));
      add(bx, by, pressure(i + 2));
    }
  }
  end();
  return pieces.map((left) => ({ ...stroke, p: left.p, ...(f ? { f: left.f } : {}) }));
}

/**
 * The page after the eraser touched (x, y). `whole` rubs out every line it touches; otherwise
 * only the bits under it go. Gives the same page back when nothing changed.
 */
export function eraseAt(ink: Ink, x: number, y: number, radius: number, whole: boolean): Ink {
  let changed = false;
  const strokes: Stroke[] = [];
  for (const s of ink.strokes) {
    if (whole) {
      if (strokeHit(s, x, y, radius)) changed = true;
      else strokes.push(s);
      continue;
    }
    const left = eraseFromStroke(s, x, y, radius);
    if (left === null) strokes.push(s);
    else {
      changed = true;
      strokes.push(...left);
    }
  }
  return changed ? { ...ink, strokes } : ink;
}

// --- Straight lines ---------------------------------------------------------------

/**
 * When a line drawn so far is nearly straight, the straight line from its first point to its
 * last (holding the pen still at the end of a line straightens it). Otherwise null.
 */
export function straightened(p: number[]): number[] | null {
  if (p.length < 4) return null;
  const [ax, ay] = [p[0], p[1]];
  const [bx, by] = [p[p.length - 2], p[p.length - 1]];
  const length = Math.hypot(bx - ax, by - ay);
  if (length < 40) return null;
  let farthest = 0;
  for (let i = 2; i + 3 < p.length; i += 2) farthest = Math.max(farthest, distanceToSegment(p[i], p[i + 1], ax, ay, bx, by));
  return farthest <= Math.max(12, length * 0.08) ? [ax, ay, bx, by] : null;
}

// --- Drawing -----------------------------------------------------------------------

const round = (n: number) => Math.round(n * 10) / 10;

/** A smooth SVG path through the points (curves through the middle of each step). */
export function strokePath(p: number[]): string {
  if (p.length === 2) return `M${round(p[0])} ${round(p[1])}l0.1 0`; // a dot
  if (p.length === 4) return `M${round(p[0])} ${round(p[1])}L${round(p[2])} ${round(p[3])}`;
  let d = `M${round(p[0])} ${round(p[1])}`;
  for (let i = 2; i + 3 < p.length; i += 2) {
    const midX = (p[i] + p[i + 2]) / 2;
    const midY = (p[i + 1] + p[i + 3]) / 2;
    d += `Q${round(p[i])} ${round(p[i + 1])} ${round(midX)} ${round(midY)}`;
  }
  return `${d}L${round(p[p.length - 2])} ${round(p[p.length - 1])}`;
}

/**
 * How a pen line is shaped: a filled outline that gets thinner where the pen pressed lightly
 * (or, without pressure, moved fast), with its wobbles smoothed out.
 */
function penOutline(p: number[], f: number[] | undefined, w: number, last: boolean): number[][] {
  const points: number[][] = [];
  for (let i = 0; i + 1 < p.length; i += 2) points.push([p[i], p[i + 1], f ? f[i / 2] / 100 : 0.5]);
  return getStroke(points, {
    size: w,
    thinning: f ? 0.5 : 0.2,
    smoothing: 0.6,
    streamline: 0.4,
    simulatePressure: !f,
    last,
    start: { cap: true },
    end: { cap: true },
  });
}

/** A filled SVG path round an outline, with rounded corners. */
function outlinePath(outline: number[][]): string {
  if (outline.length < 2) return '';
  let d = `M${round(outline[0][0])} ${round(outline[0][1])}Q`;
  for (let i = 0; i < outline.length; i++) {
    const [x0, y0] = outline[i];
    const [x1, y1] = outline[(i + 1) % outline.length];
    d += `${round(x0)} ${round(y0)} ${round((x0 + x1) / 2)} ${round((y0 + y1) / 2)} `;
  }
  return `${d.trimEnd()}Z`;
}

const outlines = new WeakMap<Stroke, string>();

/** The filled outline of a finished pen line (a line never changes, so each is worked out once). */
export function penPath(stroke: Stroke): string {
  let d = outlines.get(stroke);
  if (d === undefined) {
    d = outlinePath(penOutline(stroke.p, stroke.f, stroke.w, true));
    outlines.set(stroke, d);
  }
  return d;
}

/** The outline of the pen line being drawn right now. */
export const livePenPath = (p: number[], f: number[] | undefined, w: number) => outlinePath(penOutline(p, f, w, false));

/** How see-through the highlighter is. */
export const HIGHLIGHTER_OPACITY = 0.35;

export const PAPER_COLORS ={ sheet: '#fffdf6', rule: '#d5e3f3', margin: '#e0786d', dot: '#b4c8e2' };
/** Gap between the lines of lined paper, and the squares of grid paper and dots of dotted paper. */
export const LINE_GAP = 56;
export const GRID_GAP = 40;
export const MARGIN_X = 96;

function paperLines(paper: Paper, height: number): string {
  if (paper === 'plain') return '';
  const lines: string[] = [];
  if (paper === 'lined') {
    for (let y = LINE_GAP * 2; y < height; y += LINE_GAP) lines.push(`M0 ${y}H${PAGE_WIDTH}`);
    return (
      `<path d="${lines.join('')}" stroke="${PAPER_COLORS.rule}" stroke-width="2" fill="none"/>` +
      `<path d="M${MARGIN_X} 0V${height}" stroke="${PAPER_COLORS.margin}" stroke-width="2" fill="none"/>`
    );
  }
  if (paper === 'dotted') {
    // A zero-length line with round ends is a dot.
    for (let y = GRID_GAP; y < height; y += GRID_GAP) {
      for (let x = GRID_GAP; x < PAGE_WIDTH; x += GRID_GAP) lines.push(`M${x} ${y}h0`);
    }
    return `<path d="${lines.join('')}" stroke="${PAPER_COLORS.dot}" stroke-width="5" stroke-linecap="round" fill="none"/>`;
  }
  for (let y = GRID_GAP; y < height; y += GRID_GAP) lines.push(`M0 ${y}H${PAGE_WIDTH}`);
  for (let x = GRID_GAP; x < PAGE_WIDTH; x += GRID_GAP) lines.push(`M${x} 0V${height}`);
  return `<path d="${lines.join('')}" stroke="${PAPER_COLORS.rule}" stroke-width="1.5" fill="none"/>`;
}

/** The page as an SVG picture: paper, then highlighter, then ink. */
export function inkToSvg(ink: Ink, { paper = true }: { paper?: boolean } = {}): string {
  const highlights = ink.strokes
    .filter((s) => s.h)
    .map((s) => `<path d="${strokePath(s.p)}" stroke="${s.c}" stroke-width="${s.w}" stroke-opacity="${HIGHLIGHTER_OPACITY}"/>`)
    .join('');
  const lines = ink.strokes
    .filter((s) => !s.h)
    .map((s) => `<path d="${penPath(s)}" fill="${s.c}"/>`)
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PAGE_WIDTH} ${ink.height}" width="${PAGE_WIDTH}" height="${ink.height}">` +
    (paper ? `<rect width="${PAGE_WIDTH}" height="${ink.height}" fill="${PAPER_COLORS.sheet}"/>${paperLines(ink.paper, ink.height)}` : '') +
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${highlights}</g>${lines}</svg>`
  );
}

/** The page as a data: URL an image can show. */
export function inkDataUri(ink: Ink, options?: { paper?: boolean }): string {
  return `data:image/svg+xml;base64,${utf8ToBase64(inkToSvg(ink, options))}`;
}

/** Space left under the last line when only the written part of a page is shown. */
const PREVIEW_MARGIN = 40;
/** A preview is never shorter than this, so a single word still reads as a piece of paper. */
const MIN_PREVIEW_HEIGHT = 200;

/** A picture of the written part of one page: `ratio` is its width divided by its height. */
export type InkPreview = { uri: string; ratio: number };

/** One heading's or question's handwriting, ready to show with the note's text. */
export type Handwriting = { page: string; title: string; sheets: InkPreview[] };

/**
 * Pictures of the pages that have writing, each cut off just below its last line, so
 * handwriting shown inside a note doesn't bring a mostly empty page with it.
 */
export function inkPreviews(sheets: Ink[]): InkPreview[] {
  return sheets.filter(hasInk).map((ink) => {
    const height = Math.round(Math.min(ink.height, Math.max(MIN_PREVIEW_HEIGHT, lowestPoint(ink) + PREVIEW_MARGIN)));
    return { uri: inkDataUri({ ...ink, height }), ratio: PAGE_WIDTH / height };
  });
}

// --- Colours -----------------------------------------------------------------------

/** Typed colour → "#rrggbb", or null. Takes "#abc", "abc", "#aabbcc" or "aabbcc". */
export function parseHexColor(text: string): string | null {
  const t = text.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(t)) return `#${[...t].map((c) => c + c).join('')}`;
  if (/^[0-9a-f]{6}$/.test(t)) return `#${t}`;
  return null;
}

/** Hue 0–360, saturation and lightness 0–100 → "#rrggbb". */
export function hslToHex(h: number, s: number, l: number): string {
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const light = Math.max(0, Math.min(100, l)) / 100;
  const a = sat * Math.min(light, 1 - light);
  const channel = (n: number) => {
    const k = (n + (((h % 360) + 360) % 360) / 30) % 12;
    const v = light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** "#rrggbb" → hue 0–360, saturation and lightness 0–100. */
export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const n = parseInt((parseHexColor(hex) ?? '#000000').slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l: Math.round(l * 100) };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

// --- Selecting ---------------------------------------------------------------------

/** Whether (x, y) is inside the shape drawn by `poly` (x, y, x, y, …; closed by itself). */
export function pointInPolygon(x: number, y: number, poly: number[]): boolean {
  let inside = false;
  const n = poly.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[2 * i];
    const yi = poly[2 * i + 1];
    const xj = poly[2 * j];
    const yj = poly[2 * j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** The lines with at least half their points inside a loop drawn round them. */
export function strokesInLasso(ink: Ink, lasso: number[]): number[] {
  if (lasso.length < 6) return [];
  const picked: number[] = [];
  ink.strokes.forEach((s, i) => {
    let inside = 0;
    for (let k = 0; k + 1 < s.p.length; k += 2) if (pointInPolygon(s.p[k], s.p[k + 1], lasso)) inside++;
    if (inside > 0 && inside * 2 >= s.p.length / 2) picked.push(i);
  });
  return picked;
}

/** The line under (x, y): ink first (it is drawn on top), then highlighter. -1 if none. */
export function strokeAt(ink: Ink, x: number, y: number, reach: number): number {
  for (const highlighter of [false, true]) {
    for (let i = ink.strokes.length - 1; i >= 0; i--) {
      const s = ink.strokes[i];
      if (!!s.h === highlighter && strokeHit(s, x, y, reach)) return i;
    }
  }
  return -1;
}

export type Bounds = { left: number; top: number; right: number; bottom: number };

/** The smallest box round the lines' points (not counting their width), or null for none. */
export function strokesBounds(strokes: Stroke[]): Bounds | null {
  if (strokes.length === 0) return null;
  const b = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const s of strokes) {
    for (let k = 0; k + 1 < s.p.length; k += 2) {
      b.left = Math.min(b.left, s.p[k]);
      b.right = Math.max(b.right, s.p[k]);
      b.top = Math.min(b.top, s.p[k + 1]);
      b.bottom = Math.max(b.bottom, s.p[k + 1]);
    }
  }
  return b;
}

/** Limits a move so the box stays on a page `height` tall. */
export function clampMove(bounds: Bounds, dx: number, dy: number, height: number): [number, number] {
  const x = Math.min(Math.max(0, PAGE_WIDTH - bounds.right), Math.max(Math.min(0, -bounds.left), dx));
  const y = Math.min(Math.max(0, height - bounds.bottom), Math.max(Math.min(0, -bounds.top), dy));
  return [Math.round(x), Math.round(y)];
}

/** The page with some lines moved by (dx, dy). */
export function moveStrokes(ink: Ink, indices: number[], dx: number, dy: number): Ink {
  const chosen = new Set(indices);
  return {
    ...ink,
    strokes: ink.strokes.map((s, i) =>
      chosen.has(i) ? { ...s, p: s.p.map((n, k) => Math.round(n + (k % 2 === 0 ? dx : dy))) } : s,
    ),
  };
}
