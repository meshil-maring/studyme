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
  /** Which pen drew it (not the highlighter): left out for the fountain pen, the first pen there was. */
  k?: 'ball' | 'pencil';
  /** How solid it is, from MIN_OPACITY to just under 1; left out when fully solid. */
  o?: number;
  /**
   * When each point was drawn, ms from the first (one per x, y pair). Android's native page keeps it
   * for the fountain pen and pencil, whose lines thin and fade with speed there; others leave it out.
   */
  t?: number[];
  /** Drawn with the shape tool (Android's native page): what shape it is part of, so it can be filled and restyled. */
  sh?: InkShape;
};

/**
 * What shape a line drawn with the shape tool is part of: its kind, the shape's id (`g`, shared by
 * its lines: an arrow has two), which of its lines this is (`p`), the box it was dragged out in
 * (`b`: x0, y0, x1, y1; a line's ends), how round its corners are (`r`, 0 to 1), and the colour
 * its inside is filled with (`f`, "#aarrggbb"; left out when not filled). The fill is drawn inside
 * the line's own points.
 */
export type InkShape = { k: string; g: string; p: number; b: [number, number, number, number]; r: number; f?: string };

/**
 * The pens: a fountain pen gets thinner where it is pressed lightly or moved fast, a ballpoint
 * keeps one width, and a pencil is soft and a little see-through.
 */
export type PenKind = 'fountain' | 'ball' | 'pencil';
export const penKindOf = (stroke: { k?: Stroke['k'] }): PenKind => stroke.k ?? 'fountain';
/** The stroke fields for a pen kind: none for the fountain pen. */
export const penKindField = (kind: PenKind): Pick<Stroke, 'k'> => (kind === 'fountain' ? {} : { k: kind });

/** The least solid a line can be made. */
export const MIN_OPACITY = 0.1;
/** How solid a pencil line is, before its own opacity. */
export const PENCIL_OPACITY = 0.82;
/** The stroke field for an opacity: none when fully solid. */
export function opacityField(opacity: number): Pick<Stroke, 'o'> {
  const o = Math.round(Math.min(1, Math.max(MIN_OPACITY, opacity)) * 100) / 100;
  return o >= 1 ? {} : { o };
}

/** How see-through a line is drawn: the highlighter and pencil are, and so is a line made less solid. */
export function strokeOpacity(stroke: Pick<Stroke, 'h' | 'k' | 'o'>): number {
  const base = stroke.h ? HIGHLIGHTER_OPACITY : stroke.k === 'pencil' ? PENCIL_OPACITY : 1;
  return base * (stroke.o ?? 1);
}

/**
 * How each pen's outline is shaped (perfect-freehand's options). lib/freehand.ts has the same
 * numbers for Android's page (a test checks they match).
 */
export function penShape(kind: PenKind, pressured: boolean): { thinning: number; smoothing: number; streamline: number } {
  if (kind === 'ball') return { thinning: 0.05, smoothing: 0.5, streamline: 0.45 };
  if (kind === 'pencil') return { thinning: pressured ? 0.35 : 0.1, smoothing: 0.35, streamline: 0.3 };
  return { thinning: pressured ? 0.5 : 0.2, smoothing: 0.6, streamline: 0.4 };
}

/**
 * Typed text on a page: a box whose top-left corner is at (x, y), in page units. Its lines are
 * kept as they were shown when it was typed (`l`), so it wraps the same way wherever the page is
 * drawn; `t` is the text as typed, for changing it.
 */
export type InkText = {
  x: number;
  y: number;
  /** How wide its longest line is. */
  w: number;
  /** Font size. */
  s: number;
  /** Colour, e.g. "#1f2933". */
  c: string;
  /** The text as typed: a line break where Enter was pressed. */
  t: string;
  /** The lines as shown. */
  l: string[];
  /** 1: written with the note's formatting (Markdown in `t`; `l` is its words as they wrap). Left out for plain text. */
  m?: 1;
};

/** `texts` is left out when a page has none, so pages without typed text are saved as before. */
export type Ink = { v: 1; paper: Paper; height: number; strokes: Stroke[]; texts?: InkText[] };

export const emptyInk = (paper: Paper = 'lined'): Ink => ({ v: 1, paper, height: PAGE_HEIGHT, strokes: [] });

const PAPERS: Paper[] = ['lined', 'grid', 'dotted', 'plain'];
const HEX = /^#[0-9a-f]{6}$/i;

/** Small, medium (its lines fall on lined paper's lines), large and heading, in page units. */
export const TEXT_SIZES = [32, 42, 56, 76];
/** A line of text is this many times as tall as its font size. */
export const TEXT_LINE_HEIGHT = 4 / 3;
/** How far a line's baseline is below the line's top, as a part of the font size. */
export const TEXT_BASELINE = 1;
/** Room kept between typed text and the page's right edge. */
export const TEXT_PAD = 24;
/** The narrowest a box being typed in is, so a box near the right edge still has room. */
export const TEXT_MIN_WIDTH = 160;
/** The most one box holds, and how many a page has. */
export const MAX_TEXT_LENGTH = 5000;
export const MAX_TEXTS = 200;
const MAX_TEXT_LINES = 400;
/** Typed text, in pictures of the page: the phone's own font where there is one, else one like it. */
export const TEXT_FONT = "Roboto, 'Segoe UI', 'Helvetica Neue', Arial, sans-serif";

export const textLineHeight = (size: number) => size * TEXT_LINE_HEIGHT;
export const textHeight = (text: InkText) => Math.max(1, text.l.length) * textLineHeight(text.s);
export const textsOf = (ink: Ink): InkText[] => ink.texts ?? [];

/** The page with these texts: `texts` is left out when there are none. */
export function withTexts(ink: Ink, texts: InkText[]): Ink {
  const { texts: _old, ...rest } = ink;
  return texts.length > 0 ? { ...rest, texts } : rest;
}

const isNumber = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

function textFrom(value: unknown, height: number): InkText | null {
  if (!value || typeof value !== 'object') return null;
  const { x, y, w, s, c, t, l } = value as Record<string, unknown>;
  if (typeof t !== 'string' || !isNumber(x) || !isNumber(y)) return null;
  const typed = t.slice(0, MAX_TEXT_LENGTH);
  if (!typed.trim()) return null;
  const size = isNumber(s) && s >= 8 && s <= 200 ? s : TEXT_SIZES[1];
  const shown =
    Array.isArray(l) && l.length > 0 && l.every((line) => typeof line === 'string')
      ? (l as string[]).slice(0, MAX_TEXT_LINES).map((line) => line.slice(0, MAX_TEXT_LENGTH))
      : typed.split('\n').slice(0, MAX_TEXT_LINES);
  // A rough width for text saved without one: about half the font size for each letter.
  const width = isNumber(w) && w > 0 ? w : Math.max(...shown.map((line) => line.length)) * size * 0.55;
  return {
    x: Math.min(PAGE_WIDTH, Math.max(0, x)),
    y: Math.min(height, Math.max(0, y)),
    w: Math.min(PAGE_WIDTH, width),
    s: size,
    c: typeof c === 'string' && HEX.test(c) ? c : '#1f2933',
    t: typed,
    l: shown,
    ...((value as { m?: unknown }).m === 1 ? { m: 1 as const } : {}),
  };
}

const HEX8 = /^#[0-9a-f]{8}$/i;

/** A line's shape (see InkShape), or null when it isn't one or can't be read. */
function shapeFrom(value: unknown): InkShape | null {
  if (!value || typeof value !== 'object') return null;
  const { k, g, p, b, r, f } = value as Record<string, unknown>;
  if (typeof k !== 'string' || !k || k.length > 40 || typeof g !== 'string' || g.length > 40) return null;
  if (!Array.isArray(b) || b.length !== 4 || !b.every(isNumber)) return null;
  return {
    k,
    g,
    p: isNumber(p) ? Math.max(0, Math.round(p)) : 0,
    b: b.map((n) => Math.round(n * 10) / 10) as [number, number, number, number],
    r: isNumber(r) ? Math.min(1, Math.max(0, r)) : 0,
    ...(typeof f === 'string' && HEX8.test(f) ? { f } : {}),
  };
}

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
  const raw = value as { paper?: unknown; height?: unknown; strokes?: unknown; texts?: unknown };
  const paper = PAPERS.includes(raw.paper as Paper) ? (raw.paper as Paper) : 'lined';
  const height =
    typeof raw.height === 'number' && raw.height > 0 ? Math.min(MAX_PAGE_HEIGHT, Math.max(PAGE_HEIGHT, raw.height)) : PAGE_HEIGHT;
  const strokes: Stroke[] = [];
  for (const s of Array.isArray(raw.strokes) ? raw.strokes : []) {
    if (!s || typeof s !== 'object') continue;
    const { c, w, h, p, f, k, o, t, sh } = s as Record<string, unknown>;
    if (!Array.isArray(p) || p.length < 2) continue;
    const points = p.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
    if (points.length < 2 || points.length % 2 !== 0) continue;
    const pressures =
      h !== 1 && Array.isArray(f) && f.length === points.length / 2 && f.every((n) => typeof n === 'number' && Number.isFinite(n))
        ? (f as number[]).map((n) => Math.min(100, Math.max(1, Math.round(n))))
        : null;
    const shape = h === 1 ? null : shapeFrom(sh);
    strokes.push({
      c: typeof c === 'string' && HEX.test(c) ? c : '#1f2933',
      w: typeof w === 'number' && w > 0 && w <= 100 ? w : 5,
      ...(h === 1 ? { h: 1 as const } : {}),
      p: points,
      ...(pressures ? { f: pressures } : {}),
      ...(h !== 1 && (k === 'ball' || k === 'pencil') ? { k } : {}),
      ...(typeof o === 'number' && Number.isFinite(o) && o < 1 ? opacityField(o) : {}),
      ...(h !== 1 && Array.isArray(t) && t.length === points.length / 2 && t.every(isNumber) ? { t: t.map((n) => Math.max(0, Math.round(n))) } : {}),
      ...(shape ? { sh: shape } : {}),
    });
  }
  const texts: InkText[] = [];
  for (const t of Array.isArray(raw.texts) ? raw.texts.slice(0, MAX_TEXTS) : []) {
    const text = textFrom(t, height);
    if (text) texts.push(text);
  }
  return withTexts({ v: 1, paper, height, strokes }, texts);
}

export function serializeInk(ink: Ink): string {
  return JSON.stringify(ink);
}

/** Something is on the page: writing or typed text. */
export const hasInk = (ink: Ink) => ink.strokes.length > 0 || textsOf(ink).length > 0;

/** A handwritten note's body has nothing drawn on any page. */
export function isBlankInk(body: string): boolean {
  return !sheetsHaveInk(parseSheets(body));
}

/** How far down anything is drawn or typed, so a page isn't made shorter than its writing. */
export function lowestPoint(ink: Ink): number {
  let lowest = 0;
  for (const s of ink.strokes) {
    for (let i = 1; i < s.p.length; i += 2) lowest = Math.max(lowest, s.p[i] + s.w / 2);
  }
  for (const t of textsOf(ink)) lowest = Math.max(lowest, t.y + textHeight(t));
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
  // A piece of a line is no longer the shape it was part of, and its points' times are gone.
  const { t: _times, sh: _shape, ...line } = stroke;
  return pieces.map((left) => ({ ...line, p: left.p, ...(f ? { f: left.f } : {}) }));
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
const round3 = (n: number) => Math.round(n * 1000) / 1000;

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
function penOutline(p: number[], f: number[] | undefined, w: number, last: boolean, kind: PenKind): number[][] {
  const points: number[][] = [];
  for (let i = 0; i + 1 < p.length; i += 2) points.push([p[i], p[i + 1], f ? f[i / 2] / 100 : 0.5]);
  return getStroke(points, {
    size: w,
    ...penShape(kind, !!f),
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
    d = outlinePath(penOutline(stroke.p, stroke.f, stroke.w, true, penKindOf(stroke)));
    outlines.set(stroke, d);
  }
  return d;
}

/** The outline of the pen line being drawn right now. */
export const livePenPath = (p: number[], f: number[] | undefined, w: number, kind: PenKind = 'fountain') =>
  outlinePath(penOutline(p, f, w, false, kind));

/** How see-through the highlighter is. */
export const HIGHLIGHTER_OPACITY = 0.35;

export const PAPER_COLORS ={ sheet: '#fffdf6', rule: '#d5e3f3', margin: '#e0786d', dot: '#b4c8e2' };
/** Gap between the lines of lined paper, and the squares of grid paper and dots of dotted paper. */
export const LINE_GAP = 56;
export const GRID_GAP = 40;
export const MARGIN_X = 96;

/** One set of the paper's lines: a path, drawn with a line of this colour and width. */
export type PaperPath = { d: string; color: string; width: number; round?: boolean };

/** The paper's lines, squares or dots, for a page `height` tall. */
export function paperPaths(paper: Paper, height: number): PaperPath[] {
  if (paper === 'plain') return [];
  const lines: string[] = [];
  if (paper === 'lined') {
    for (let y = LINE_GAP * 2; y < height; y += LINE_GAP) lines.push(`M0 ${y}H${PAGE_WIDTH}`);
    return [
      { d: lines.join(''), color: PAPER_COLORS.rule, width: 2 },
      { d: `M${MARGIN_X} 0V${height}`, color: PAPER_COLORS.margin, width: 2 },
    ];
  }
  if (paper === 'dotted') {
    // A zero-length line with round ends is a dot.
    for (let y = GRID_GAP; y < height; y += GRID_GAP) {
      for (let x = GRID_GAP; x < PAGE_WIDTH; x += GRID_GAP) lines.push(`M${x} ${y}h0`);
    }
    return [{ d: lines.join(''), color: PAPER_COLORS.dot, width: 5, round: true }];
  }
  for (let y = GRID_GAP; y < height; y += GRID_GAP) lines.push(`M0 ${y}H${PAGE_WIDTH}`);
  for (let x = GRID_GAP; x < PAGE_WIDTH; x += GRID_GAP) lines.push(`M${x} 0V${height}`);
  return [{ d: lines.join(''), color: PAPER_COLORS.rule, width: 1.5 }];
}

function paperLines(paper: Paper, height: number): string {
  return paperPaths(paper, height)
    .map(
      (p) =>
        `<path d="${p.d}" stroke="${p.color}" stroke-width="${p.width}"${p.round ? ' stroke-linecap="round"' : ''} fill="none"/>`,
    )
    .join('');
}

/**
 * Text that can go in an SVG picture: <, & and quotes escaped, and characters XML doesn't allow
 * (which would stop the whole picture from showing) left out.
 */
export function xmlText(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      // Half of a pair (an emoji, say): kept only with its other half.
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) out += text[i] + text[++i];
      continue;
    }
    if ((code >= 0xdc00 && code <= 0xdfff) || code === 0xfffe || code === 0xffff) continue;
    if (code < 0x20 && code !== 0x09) continue;
    const ch = text[i];
    out += ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : ch;
  }
  return out;
}

/** Typed text as SVG: each line where its baseline goes. */
function textsSvg(texts: InkText[]): string {
  if (texts.length === 0) return '';
  const boxes = texts
    .map((t) => {
      const lines = t.l
        .map((line, i) =>
          line ? `<text x="${round(t.x)}" y="${round(t.y + t.s * TEXT_BASELINE + i * textLineHeight(t.s))}">${xmlText(line)}</text>` : '',
        )
        .join('');
      return `<g fill="${t.c}" font-size="${round(t.s)}">${lines}</g>`;
    })
    .join('');
  return `<g font-family="${TEXT_FONT}" xml:space="preserve">${boxes}</g>`;
}

/** A filled shape's inside, under its line: the line's own points, closed. '' for anything else. */
function fillSvg(stroke: Stroke): string {
  const fill = stroke.sh?.f;
  if (!fill || stroke.p.length < 6) return '';
  const alpha = parseInt(fill.slice(1, 3), 16) / 255;
  if (alpha <= 0) return '';
  let d = `M${round(stroke.p[0])} ${round(stroke.p[1])}`;
  for (let i = 2; i + 1 < stroke.p.length; i += 2) d += `L${round(stroke.p[i])} ${round(stroke.p[i + 1])}`;
  return `<path d="${d}Z" fill="#${fill.slice(3)}"${alpha < 1 ? ` fill-opacity="${round3(alpha)}"` : ''}/>`;
}

/** The page as an SVG picture: paper, then highlighter, then ink (filled shapes' insides under their lines), then typed text. */
export function inkToSvg(ink: Ink, { paper = true }: { paper?: boolean } = {}): string {
  const highlights = ink.strokes
    .filter((s) => s.h)
    .map((s) => `<path d="${strokePath(s.p)}" stroke="${s.c}" stroke-width="${s.w}" stroke-opacity="${round3(strokeOpacity(s))}"/>`)
    .join('');
  const lines = ink.strokes
    .filter((s) => !s.h)
    .map((s) => {
      const opacity = strokeOpacity(s);
      return `${fillSvg(s)}<path d="${penPath(s)}" fill="${s.c}"${opacity < 1 ? ` fill-opacity="${round3(opacity)}"` : ''}/>`;
    })
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${PAGE_WIDTH} ${ink.height}" width="${PAGE_WIDTH}" height="${ink.height}">` +
    (paper ? `<rect width="${PAGE_WIDTH}" height="${ink.height}" fill="${PAPER_COLORS.sheet}"/>${paperLines(ink.paper, ink.height)}` : '') +
    `<g fill="none" stroke-linecap="round" stroke-linejoin="round">${highlights}</g>${lines}${textsSvg(textsOf(ink))}</svg>`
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
      chosen.has(i)
        ? {
            ...s,
            p: s.p.map((n, k) => Math.round(n + (k % 2 === 0 ? dx : dy))),
            ...(s.sh ? { sh: { ...s.sh, b: s.sh.b.map((n, k) => Math.round(n + (k % 2 === 0 ? dx : dy))) as InkShape['b'] } } : {}),
          }
        : s,
    ),
  };
}

// --- Typed text -------------------------------------------------------------------------

/** The box a text takes up. */
export function textBounds(text: InkText): Bounds {
  return { left: text.x, top: text.y, right: text.x + text.w, bottom: text.y + textHeight(text) };
}

/** The box round some lines and texts, or null for none. */
export function itemsBounds(strokes: Stroke[], texts: InkText[]): Bounds | null {
  const boxes = texts.map(textBounds);
  const lines = strokesBounds(strokes);
  if (lines) boxes.push(lines);
  if (boxes.length === 0) return null;
  return {
    left: Math.min(...boxes.map((b) => b.left)),
    top: Math.min(...boxes.map((b) => b.top)),
    right: Math.max(...boxes.map((b) => b.right)),
    bottom: Math.max(...boxes.map((b) => b.bottom)),
  };
}

/** The text under (x, y), within `reach`: the newest first (it is drawn on top). -1 if none. */
export function textAt(ink: Ink, x: number, y: number, reach: number): number {
  const texts = textsOf(ink);
  for (let i = texts.length - 1; i >= 0; i--) {
    const b = textBounds(texts[i]);
    if (x >= b.left - reach && x <= b.right + reach && y >= b.top - reach && y <= b.bottom + reach) return i;
  }
  return -1;
}

/** The texts whose middle is inside a loop drawn round them. */
export function textsInLasso(ink: Ink, lasso: number[]): number[] {
  if (lasso.length < 6) return [];
  const picked: number[] = [];
  textsOf(ink).forEach((t, i) => {
    const b = textBounds(t);
    if (pointInPolygon((b.left + b.right) / 2, (b.top + b.bottom) / 2, lasso)) picked.push(i);
  });
  return picked;
}

/** The page with some texts moved by (dx, dy). */
export function moveTexts(ink: Ink, indices: number[], dx: number, dy: number): Ink {
  if (indices.length === 0) return ink;
  const chosen = new Set(indices);
  return withTexts(
    ink,
    textsOf(ink).map((t, i) => (chosen.has(i) ? { ...t, x: Math.round(t.x + dx), y: Math.round(t.y + dy) } : t)),
  );
}

/** How far typed text on lined paper starts to the right of the margin line. */
export const TEXT_AFTER_MARGIN = 12;

/**
 * Where a new text goes when the page is tapped at (x, y): its first line starts there. On lined
 * paper it starts just right of the margin line, wherever the tap was, and its first line sits in
 * the middle of the row tapped, between two ruled lines (a tap above the first line uses the first row).
 */
export function textPlacement(ink: Ink, x: number, y: number, size: number): { x: number; y: number } {
  const lowest = Math.max(0, ink.height - textLineHeight(size));
  if (ink.paper === 'lined') {
    const first = LINE_GAP * 2;
    const rowTop = first + Math.max(0, Math.floor((y - first) / LINE_GAP)) * LINE_GAP;
    const top = rowTop + (LINE_GAP - textLineHeight(size)) / 2;
    return { x: MARGIN_X + TEXT_AFTER_MARGIN, y: Math.round(Math.min(lowest, Math.max(0, top))) };
  }
  const left = Math.round(Math.min(PAGE_WIDTH - TEXT_PAD - TEXT_MIN_WIDTH, Math.max(TEXT_PAD, x)));
  return { x: left, y: Math.round(Math.min(lowest, Math.max(0, y - textLineHeight(size) / 2))) };
}

/** How wide a text starting at `x` can be before it reaches the page's right edge. */
export const textWrapWidth = (x: number) => Math.max(TEXT_MIN_WIDTH, PAGE_WIDTH - TEXT_PAD - x);

/**
 * Where a text at (x, y) goes when it is dragged by (dx, dy), page units: it stays on a page
 * `height` tall, with room to type before the right edge, as a new text does.
 */
export function textMovedBy(
  text: Pick<InkText, 'x' | 'y' | 's'>,
  dx: number,
  dy: number,
  height: number,
): { x: number; y: number } {
  const lowest = Math.max(0, height - textLineHeight(text.s));
  return {
    x: Math.round(Math.min(PAGE_WIDTH - TEXT_PAD - TEXT_MIN_WIDTH, Math.max(0, text.x + dx))),
    y: Math.round(Math.min(lowest, Math.max(0, text.y + dy))),
  };
}
