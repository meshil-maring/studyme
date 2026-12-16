// Builds src/lib/math-glyphs.generated.ts: the outline of every letter and symbol in KaTeX's fonts,
// as SVG path data. The phone app draws each formula as one SVG picture (src/lib/math-svg.ts),
// with KaTeX's own layout and these outlines, so it needs no web view and no font files at run time.
//
// Reads the TrueType files KaTeX ships (node_modules/katex/dist/fonts/*.ttf): their glyph outlines
// ('glyf', with 'loca', 'cmap' and 'head'). Outlines are in font units, y up, 1000 to the em.
//
// Runs on `npm install` (postinstall). The output is not committed (see .gitignore).
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'src/lib/math-glyphs.generated.ts');
const fontsDir = join(dirname(require.resolve('katex/dist/katex.min.css')), 'fonts');

/** The tables of a TrueType font, by tag. */
function tablesOf(view) {
  const tables = {};
  const count = view.getUint16(4);
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    const tag = String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
    tables[tag] = view.getUint32(at + 8);
  }
  for (const tag of ['head', 'maxp', 'loca', 'glyf', 'cmap', 'hhea', 'hmtx']) {
    if (tables[tag] === undefined) throw new Error(`A KaTeX font has no '${tag}' table: its format changed.`);
  }
  return tables;
}

/** Character code -> glyph number, from the font's Unicode 'cmap' (format 4 or 12). */
function characterMap(view, cmap) {
  const map = new Map();
  const count = view.getUint16(cmap + 2);
  const subtables = [];
  for (let i = 0; i < count; i++) {
    const platform = view.getUint16(cmap + 4 + i * 8);
    const encoding = view.getUint16(cmap + 6 + i * 8);
    const offset = view.getUint32(cmap + 8 + i * 8);
    if (platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10))) subtables.push(cmap + offset);
  }
  for (const at of subtables) {
    const format = view.getUint16(at);
    if (format === 4) {
      const segments = view.getUint16(at + 6) / 2;
      const ends = at + 14;
      const starts = ends + segments * 2 + 2;
      const deltas = starts + segments * 2;
      const rangeOffsets = deltas + segments * 2;
      for (let s = 0; s < segments; s++) {
        const end = view.getUint16(ends + s * 2);
        const start = view.getUint16(starts + s * 2);
        const delta = view.getInt16(deltas + s * 2);
        const rangeOffset = view.getUint16(rangeOffsets + s * 2);
        for (let code = start; code <= end && code !== 0xffff; code++) {
          let glyph;
          if (rangeOffset === 0) glyph = (code + delta) & 0xffff;
          else {
            const glyphAt = rangeOffsets + s * 2 + rangeOffset + (code - start) * 2;
            glyph = view.getUint16(glyphAt);
            if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
          }
          if (glyph !== 0 && !map.has(code)) map.set(code, glyph);
        }
      }
    } else if (format === 12) {
      const groups = view.getUint32(at + 12);
      for (let g = 0; g < groups; g++) {
        const first = view.getUint32(at + 16 + g * 12);
        const last = view.getUint32(at + 20 + g * 12);
        const glyph = view.getUint32(at + 24 + g * 12);
        for (let code = first; code <= last; code++) if (!map.has(code)) map.set(code, glyph + code - first);
      }
    }
  }
  return map;
}

const ON_CURVE = 1;
const X_SHORT = 2;
const Y_SHORT = 4;
const REPEAT = 8;
const X_SAME_OR_POSITIVE = 16;
const Y_SAME_OR_POSITIVE = 32;

/** A glyph's contours, each a list of points {x, y, on}. Composite glyphs are put together. */
function contoursOf(view, tables, loca, glyph, depth = 0) {
  const start = loca[glyph];
  if (loca[glyph + 1] === start || depth > 8) return [];
  const at = tables.glyf + start;
  const contourCount = view.getInt16(at);
  if (contourCount >= 0) {
    const ends = [];
    for (let i = 0; i < contourCount; i++) ends.push(view.getUint16(at + 10 + i * 2));
    const pointCount = contourCount ? ends[contourCount - 1] + 1 : 0;
    let p = at + 10 + contourCount * 2;
    p += 2 + view.getUint16(p); // the instructions
    const flags = [];
    while (flags.length < pointCount) {
      const flag = view.getUint8(p++);
      flags.push(flag);
      if (flag & REPEAT) for (let r = view.getUint8(p++); r > 0; r--) flags.push(flag);
    }
    const read = (short, same) => {
      const values = [];
      let value = 0;
      for (const flag of flags) {
        if (flag & short) {
          const delta = view.getUint8(p++);
          value += flag & same ? delta : -delta;
        } else if (!(flag & same)) {
          value += view.getInt16(p);
          p += 2;
        }
        values.push(value);
      }
      return values;
    };
    const xs = read(X_SHORT, X_SAME_OR_POSITIVE);
    const ys = read(Y_SHORT, Y_SAME_OR_POSITIVE);
    const contours = [];
    let first = 0;
    for (const end of ends) {
      const contour = [];
      for (let i = first; i <= end; i++) contour.push({ x: xs[i], y: ys[i], on: (flags[i] & ON_CURVE) !== 0 });
      contours.push(contour);
      first = end + 1;
    }
    return contours;
  }
  // A composite glyph: parts of other glyphs, each moved (and perhaps scaled).
  const contours = [];
  let p = at + 10;
  for (;;) {
    const flags = view.getUint16(p);
    const part = view.getUint16(p + 2);
    p += 4;
    let dx;
    let dy;
    if (flags & 1) {
      dx = view.getInt16(p);
      dy = view.getInt16(p + 2);
      p += 4;
    } else {
      dx = view.getInt8(p);
      dy = view.getInt8(p + 1);
      p += 2;
    }
    if (!(flags & 2)) throw new Error('A KaTeX glyph is placed by matching points, which this reader does not do.');
    let [a, b, c, d] = [1, 0, 0, 1];
    const f2dot14 = (q) => view.getInt16(q) / 16384;
    if (flags & 8) {
      a = d = f2dot14(p);
      p += 2;
    } else if (flags & 64) {
      a = f2dot14(p);
      d = f2dot14(p + 2);
      p += 4;
    } else if (flags & 128) {
      a = f2dot14(p);
      b = f2dot14(p + 2);
      c = f2dot14(p + 4);
      d = f2dot14(p + 6);
      p += 8;
    }
    for (const contour of contoursOf(view, tables, loca, part, depth + 1)) {
      contours.push(contour.map(({ x, y, on }) => ({ x: a * x + c * y + dx, y: b * x + d * y + dy, on })));
    }
    if (!(flags & 32)) break;
  }
  return contours;
}

const midpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });

/**
 * Contours as SVG path data, with TrueType's quadratic curves: two control points in a row have a
 * point on the curve halfway between them. Moves are relative and in whole units (a thousandth of
 * an em), which keeps the data small.
 */
function pathOf(contours) {
  let d = '';
  // Where the pen is, in whole units.
  let penX = 0;
  let penY = 0;
  const numbers = (...values) => {
    let text = '';
    for (const value of values) text += value < 0 || text === '' ? String(value) : ` ${value}`;
    return text;
  };
  const move = (command, ...points) => {
    const values = [];
    let x = penX;
    let y = penY;
    for (const pt of points) {
      x = Math.round(pt.x);
      y = Math.round(pt.y);
      values.push(x - penX, y - penY);
    }
    // Every point of a command is relative to where the command starts.
    d += command + numbers(...values);
    penX = x;
    penY = y;
  };
  for (const points of contours) {
    const n = points.length;
    if (n === 0) continue;
    // Start on a point on the curve; if there is none, halfway between the first two.
    const first = points.findIndex((pt) => pt.on);
    const start = first === -1 ? midpoint(points[0], points[1 % n]) : points[first];
    const rest = first === -1 ? [...points.slice(1), points[0]] : [...points.slice(first + 1), ...points.slice(0, first)];
    move('m', start);
    const startX = penX;
    const startY = penY;
    let control = null;
    for (const pt of rest) {
      if (pt.on) {
        if (control) move('q', control, pt);
        else move('l', pt);
        control = null;
      } else {
        if (control) move('q', control, midpoint(control, pt));
        control = pt;
      }
    }
    if (control) move('q', control, start);
    d += 'z';
    // "z" takes the pen back to where the contour started.
    penX = startX;
    penY = startY;
  }
  return d;
}

// The fonts formulas need. The others (sans serif, typewriter, Fraktur, script, and the bold italic
// faces) are drawn with the nearest of these (see FONT_STAND_INS in src/lib/math-svg.ts), which
// keeps the app about 360 KB smaller.
const KEEP = new Set([
  'AMS-Regular',
  'Caligraphic-Regular',
  'Main-Bold',
  'Main-Italic',
  'Main-Regular',
  'Math-Italic',
  'Size1-Regular',
  'Size2-Regular',
  'Size3-Regular',
  'Size4-Regular',
]);

const fonts = {};
for (const file of readdirSync(fontsDir).filter((name) => KEEP.has(name.replace(/^KaTeX_|\.ttf$/g, ''))).sort()) {
  const bytes = readFileSync(join(fontsDir, file));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = tablesOf(view);
  const unitsPerEm = view.getUint16(tables.head + 18);
  if (unitsPerEm !== 1000) throw new Error(`${file} has ${unitsPerEm} units to the em; math-svg.ts expects 1000.`);
  const longOffsets = view.getInt16(tables.head + 50) === 1;
  const glyphCount = view.getUint16(tables.maxp + 4);
  const loca = [];
  for (let i = 0; i <= glyphCount; i++) loca.push(longOffsets ? view.getUint32(tables.loca + i * 4) : view.getUint16(tables.loca + i * 2) * 2);
  // How far each glyph moves the pen (the last width repeats for the glyphs after it).
  const widthCount = view.getUint16(tables.hhea + 34);
  const advanceOf = (glyph) => view.getUint16(tables.hmtx + 4 * Math.min(glyph, widthCount - 1));
  const glyphs = {};
  for (const [code, glyph] of [...characterMap(view, tables.cmap)].sort((a, b) => a[0] - b[0])) {
    const path = pathOf(contoursOf(view, tables, loca, glyph));
    // The box the outline fits in, from the glyph's header.
    const box = tables.glyf + loca[glyph];
    const bounds = [2, 4, 6, 8].map((offset) => view.getInt16(box + offset));
    // "advance" for a space; "advance,xMin,yMin,xMax,yMax,outline" for the rest.
    glyphs[code] = path ? `${advanceOf(glyph)},${bounds.join(',')},${path}` : String(advanceOf(glyph));
  }
  fonts[file.replace(/^KaTeX_|\.ttf$/g, '')] = glyphs;
}
const missing = [...KEEP].filter((name) => !fonts[name]);
if (missing.length) throw new Error(`KaTeX no longer ships ${missing.join(', ')}.`);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  `// Generated by scripts/build-math-glyphs.mjs from KaTeX's fonts. Do not edit.\n` +
    `// Font name (as in KaTeX's font files) -> character code -> "advance,xMin,yMin,xMax,yMax,outline": how far the\n` +
    `// glyph moves the pen, the box its outline fits in, and the outline (SVG path data, relative moves), in\n` +
    `// units of 1/1000 em, y up. A space has only its advance.\n` +
    `export const MATH_GLYPHS: Record<string, Record<number, string>> = ${JSON.stringify(fonts)};\n`,
);
const size = Object.values(fonts).reduce((n, glyphs) => n + Object.values(glyphs).reduce((m, path) => m + path.length, 0), 0);
console.log(`math glyphs: ${Object.keys(fonts).length} fonts, ${Math.round(size / 1024)} KB -> ${out}`);
