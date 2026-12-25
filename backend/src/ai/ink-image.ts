import { promisify } from 'node:util';
import { deflate } from 'node:zlib';

import { PAGE_WIDTH, strokeOpacity, type Ink, type Stroke } from '../share/app/ink.ts';

// Handwriting as pictures a model can read (the read_handwriting action, handwriting-actions.ts).
// A handwritten note is saved as its lines (share/app/ink.ts, the app's own code), and models read
// pictures, so the written part of each page is drawn here: each line filled in pixel by pixel and
// packed as a PNG with node:zlib, no image library. A page is drawn 1000 pixels wide (a pixel for
// each page unit). A long page is cut into several pictures, between lines of writing where it can
// be, so that no picture is too big for a model to read without shrinking it.

const pack = promisify(deflate);

/** Room kept round the writing, in page units. */
const MARGIN = 24;
/**
 * The tallest picture, in page units: about 20 lines of lined paper. 1000 × 1100 pixels is within
 * what models read at full size.
 */
export const PICTURE_HEIGHT = 1100;
/**
 * A picture is cut at the emptiest rows within this much of its bottom, so none is shorter than
 * PICTURE_HEIGHT − CUT_ROOM, but the last.
 */
const CUT_ROOM = 300;
/** Where a cut has to go through writing, the next picture starts this much higher, so the cut line is whole in one of them. */
const OVERLAP = 40;
/** The thinnest a line is drawn (its half-width, in pixels), so the finest pen still shows. */
const MIN_RADIUS = 0.9;
/** Pen colours lighter than this (0–255) are darkened for the model, keeping their colour. */
const LIGHTEST_INK = 150;

/** A band across a page, drawn as one picture: page units from the top of the page. */
export type PictureSpan = { top: number; bottom: number };

/** Half the width of a line: how far its ink reaches round each point. */
const radiusOf = (stroke: Stroke) => Math.max(MIN_RADIUS, stroke.w / 2);

/**
 * How many steps a line has (x, y, x, y, … points): one from each point to the next. A dot, a
 * single point, has one step from its point to itself.
 */
const stepsOf = (p: number[]) => Math.max(1, p.length / 2 - 1);

/** How many rows of the page each line covers, from `top` to `bottom`: the cuts go where there are fewest. */
function inkRows(ink: Ink, top: number, bottom: number): Int32Array {
  const size = bottom - top;
  const change = new Int32Array(size + 1);
  for (const stroke of ink.strokes) {
    const r = radiusOf(stroke);
    const p = stroke.p;
    for (let step = 0; step < stepsOf(p); step++) {
      const y1 = p[2 * step + 1];
      const y2 = 2 * step + 3 < p.length ? p[2 * step + 3] : y1;
      const from = Math.max(0, Math.floor(Math.min(y1, y2) - r) - top);
      const to = Math.min(size - 1, Math.ceil(Math.max(y1, y2) + r) - top);
      if (from > to) continue;
      change[from]++;
      change[to + 1]--;
    }
  }
  const rows = new Int32Array(size);
  let running = 0;
  for (let y = 0; y < size; y++) {
    running += change[y];
    rows[y] = running;
  }
  return rows;
}

/** The middle of the longest stretch of rows with the least ink, from `from` to `to`; a later one wins a tie. */
function emptiest(rows: Int32Array, from: number, to: number): number {
  let least = Infinity;
  for (let y = from; y <= to; y++) least = Math.min(least, rows[y]);
  let best = to;
  let bestLength = 0;
  let start = -1;
  for (let y = from; y <= to + 1; y++) {
    if (y <= to && rows[y] === least) {
      if (start < 0) start = y;
      continue;
    }
    if (start >= 0 && y - start >= bestLength) {
      bestLength = y - start;
      best = start + Math.floor(bestLength / 2);
    }
    start = -1;
  }
  return best;
}

/**
 * Where a page's pictures go: from just above its first writing to just below its last, cut into
 * bands of at most PICTURE_HEIGHT. None for a page with no writing.
 */
export function pictureSpans(ink: Ink): PictureSpan[] {
  let first = Infinity;
  let last = -Infinity;
  for (const stroke of ink.strokes) {
    const r = radiusOf(stroke);
    for (let i = 1; i < stroke.p.length; i += 2) {
      first = Math.min(first, stroke.p[i] - r);
      last = Math.max(last, stroke.p[i] + r);
    }
  }
  const top = Math.max(0, Math.floor(first - MARGIN));
  const bottom = Math.min(ink.height, Math.ceil(last + MARGIN));
  // No writing, or only outside the page (a damaged file).
  if (!(bottom > top)) return [];

  const rows = inkRows(ink, top, bottom);
  const spans: PictureSpan[] = [];
  let start = top;
  while (bottom - start > PICTURE_HEIGHT) {
    const end = start + PICTURE_HEIGHT;
    const cut = emptiest(rows, end - CUT_ROOM - top, end - top) + top;
    spans.push({ top: start, bottom: cut });
    start = rows[cut - top] > 0 ? cut - OVERLAP : cut;
  }
  spans.push({ top: start, bottom });
  return spans;
}

/**
 * About how many pixels drawing the page takes: each step of each line, its length times its
 * width. It bounds the time one request can take; a page of dense writing needs a few million.
 */
export function inkWork(ink: Ink): number {
  let work = 0;
  for (const stroke of ink.strokes) {
    const across = 2 * (radiusOf(stroke) + 0.5) + 1;
    const p = stroke.p;
    if (p.length === 2) work += across * across;
    for (let i = 0; i + 3 < p.length; i += 2) work += (Math.hypot(p[i + 2] - p[i], p[i + 3] - p[i + 1]) + across) * across;
  }
  return work;
}

// --- Drawing ----------------------------------------------------------------------------------

type Canvas = {
  width: number;
  height: number;
  /** The picture: red, green, blue for each pixel, row by row. */
  rgb: Uint8Array;
  /** How much of each pixel the line being drawn covers (0–1); back to 0 once it is painted. */
  cover: Float32Array;
  /** The pixels the line being drawn covers. */
  touched: number[];
};

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Where the row at height `y` is within `reach` of the segment from a to b: the x range, or null.
 * The shape is a rectangle along the segment with a round end at each point; it is convex, so
 * what a row crosses is one range: the widest of the three parts' ranges.
 */
function rowRange(y: number, ax: number, ay: number, bx: number, by: number, reach: number): [number, number] | null {
  let from = Infinity;
  let to = -Infinity;
  for (const [cx, cy] of [
    [ax, ay],
    [bx, by],
  ]) {
    const dy = y - cy;
    if (Math.abs(dy) > reach) continue;
    const half = Math.sqrt(reach * reach - dy * dy);
    from = Math.min(from, cx - half);
    to = Math.max(to, cx + half);
  }
  const length = Math.hypot(bx - ax, by - ay);
  if (length > 0) {
    // Along the segment (0 to length) and across it (−reach to reach) are both straight lines in x.
    const ux = (bx - ax) / length;
    const uy = (by - ay) / length;
    let lo = -Infinity;
    let hi = Infinity;
    const within = (slope: number, offset: number, min: number, max: number) => {
      if (Math.abs(slope) < 1e-9) {
        if (offset < min || offset > max) hi = -Infinity;
        return;
      }
      const x1 = (min - offset) / slope;
      const x2 = (max - offset) / slope;
      lo = Math.max(lo, Math.min(x1, x2));
      hi = Math.min(hi, Math.max(x1, x2));
    };
    within(ux, (y - ay) * uy - ax * ux, 0, length);
    within(-uy, (y - ay) * ux + ax * uy, -reach, reach);
    if (lo <= hi) {
      from = Math.min(from, lo);
      to = Math.max(to, hi);
    }
  }
  return from <= to ? [from, to] : null;
}

/** "#rrggbb" → its red, green and blue; a pen colour too light to read well is darkened. */
function colourOf(hex: string, darken: boolean): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const rgb: [number, number, number] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const light = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  if (!darken || light <= LIGHTEST_INK) return rgb;
  return rgb.map((c) => Math.round((c * LIGHTEST_INK) / light)) as [number, number, number];
}

/** Paints one line onto the picture, `top` being the page row at the top of the picture. */
function drawLine(canvas: Canvas, stroke: Stroke, top: number, opacity: number) {
  const { width, height, rgb, cover, touched } = canvas;
  const r = radiusOf(stroke);
  // Pixels at the edge are partly covered: up to half a pixel further.
  const reach = r + 0.5;
  const p = stroke.p;
  let lowest = -Infinity;
  let highest = Infinity;
  for (let i = 1; i < p.length; i += 2) {
    highest = Math.min(highest, p[i]);
    lowest = Math.max(lowest, p[i]);
  }
  if (lowest - top + reach < 0 || highest - top - reach > height) return;

  touched.length = 0;
  for (let step = 0; step < stepsOf(p); step++) {
    const i = 2 * step;
    const ax = p[i];
    const ay = p[i + 1] - top;
    const bx = i + 3 < p.length ? p[i + 2] : ax;
    const by = i + 3 < p.length ? p[i + 3] - top : ay;
    const firstRow = Math.max(0, Math.floor(Math.min(ay, by) - reach));
    const lastRow = Math.min(height - 1, Math.ceil(Math.max(ay, by) + reach));
    for (let py = firstRow; py <= lastRow; py++) {
      const y = py + 0.5;
      const range = rowRange(y, ax, ay, bx, by, reach);
      if (!range) continue;
      const firstX = Math.max(0, Math.ceil(range[0] - 0.5));
      const lastX = Math.min(width - 1, Math.floor(range[1] - 0.5));
      for (let px = firstX; px <= lastX; px++) {
        const amount = Math.min(1, reach - distanceToSegment(px + 0.5, y, ax, ay, bx, by));
        if (amount <= 0) continue;
        const at = py * width + px;
        if (cover[at] === 0) touched.push(at);
        if (amount > cover[at]) cover[at] = amount;
      }
    }
  }

  // Each pixel is painted once for the whole line, so a see-through highlighter is even where its steps overlap.
  const colour = colourOf(stroke.c, opacity === 1);
  for (const at of touched) {
    const alpha = cover[at] * opacity;
    cover[at] = 0;
    for (let k = 0; k < 3; k++) {
      const o = at * 3 + k;
      rgb[o] = Math.round(rgb[o] + (colour[k] - rgb[o]) * alpha);
    }
  }
}

/** One band of the page as a PNG picture, PAGE_WIDTH pixels wide: highlighter first, then the ink over it. */
export async function drawPicture(ink: Ink, span: PictureSpan): Promise<Uint8Array> {
  const width = PAGE_WIDTH;
  const height = Math.max(1, Math.round(span.bottom - span.top));
  const canvas: Canvas = {
    width,
    height,
    rgb: new Uint8Array(width * height * 3).fill(255),
    cover: new Float32Array(width * height),
    touched: [],
  };
  for (const stroke of ink.strokes) if (stroke.h) drawLine(canvas, stroke, span.top, strokeOpacity(stroke));
  for (const stroke of ink.strokes) if (!stroke.h) drawLine(canvas, stroke, span.top, strokeOpacity(stroke));
  return encodePng(width, height, canvas.rgb);
}

/** A page's writing as PNG pictures (data: URLs), top to bottom. Drawn one at a time, to keep memory low. */
export async function pagePictures(ink: Ink): Promise<string[]> {
  const urls: string[] = [];
  for (const span of pictureSpans(ink)) {
    urls.push(`data:image/png;base64,${Buffer.from(await drawPicture(ink, span)).toString('base64')}`);
  }
  return urls;
}

// --- PNG ----------------------------------------------------------------------------------------

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A PNG chunk: its length, type, data and checksum. */
function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** An 8-bit RGB picture as a PNG file. */
export async function encodePng(width: number, height: number, rgb: Uint8Array): Promise<Uint8Array> {
  const stride = width * 3;
  // Each row starts with its filter: 0, none (white paper packs small without one).
  const rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rows.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits per colour
  header[9] = 2; // RGB
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', await pack(rows)), chunk('IEND', new Uint8Array(0))]);
}
