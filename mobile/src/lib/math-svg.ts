// Formulas drawn as SVG pictures, for the app's own screens on Android and iOS, which have no
// browser engine to show KaTeX's HTML (the web app shows KaTeX's HTML itself, see
// components/ui/formula.web.tsx).
//
// KaTeX lays the formula out, exactly as on the web. This file reads KaTeX's laid-out tree, places
// each glyph, line and stretchy symbol where KaTeX's stylesheet would put it, and draws the glyphs
// from KaTeX's own fonts: their outlines are in math-glyphs.generated.ts, made on install by
// scripts/build-math-glyphs.mjs. The result is one SVG for a formula (or, for a long one inside a
// line of text, a few pieces it can wrap between), shown with expo-image like a note's diagrams.
//
// Safety: KaTeX runs with trust off, so a formula can't bring links, pictures or classes. What the
// SVG holds is glyph outlines (from the fonts), KaTeX's own stretchy shapes, numbers, colours KaTeX
// accepted (checked again here) and, for a character KaTeX's fonts don't have, that character,
// escaped.
import katex from 'katex';
import 'katex/contrib/mhchem'; // \ce{H2O} and \pu{…} for chemistry

import { MATH_MACROS } from '@/lib/math-html';
import { MATH_GLYPHS } from '@/lib/math-glyphs.generated';

/** A formula, or a piece of one, as a picture. */
export type MathPicture = {
  /** The SVG, drawn in INK (see mathPictureUri). */
  svg: string;
  /** Its width and height, in ems of the text around it. */
  width: number;
  height: number;
  /** How far it reaches below the baseline of the text around it, in ems of that text. */
  descent: number;
};

/** KaTeX sets formulas this much larger than the text around them (its .katex font-size). */
export const MATH_SCALE = 1.21;

/** Stands in for the colour until the picture is shown (it is the text's colour). */
const INK = '#010203';

// --- KaTeX's laid-out tree -----------------------------------------------------------------
// katex.__renderToHTMLTree is KaTeX's own (it builds the HTML the web shows from it). Its nodes are
// spans (classes, inline style, children), symbols (text in one font), and SVG shapes for
// stretchy things (roots, long arrows, braces, tall brackets).

type KNode = {
  classes?: string[];
  children?: KNode[];
  style?: Partial<Record<string, string>>;
  attributes?: Partial<Record<string, string>>;
  height?: number;
  depth?: number;
  text?: string;
  italic?: number;
  toMarkup?: () => string;
};

type NodeClass = abstract new (...args: never[]) => unknown;
type KatexInternals = {
  __renderToHTMLTree: (tex: string, options: katex.KatexOptions) => KNode;
  __domTree: { Span: NodeClass; SymbolNode: NodeClass; SvgNode: NodeClass; PathNode: NodeClass; LineNode: NodeClass };
};

const internals = katex as unknown as KatexInternals;
const dom = internals.__domTree;

const classesOf = (node: KNode) => new Set((node.classes ?? []).filter(Boolean));
const hasClass = (node: KNode, name: string) => node.classes?.includes(name) ?? false;

/** A length in KaTeX's inline styles, in ems of the element's own font size ("0.2778em"). */
function ems(value: string | undefined): number {
  if (!value) return 0;
  const match = /^\s*(-?[\d.]+)(em|px)?\s*$/.exec(value);
  if (!match) return 0;
  // Only borders' "1px" minimum is in pixels; at the usual 16px text, 1px is 1/16 em.
  return match[2] === 'px' ? Number(match[1]) / 16 : Number(match[1]);
}

/** The left and right lengths of a "margin" shorthand ("0 -0.025em"). */
function marginSides(value: string | undefined): [number, number] {
  const parts = (value ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return [0, 0];
  const right = parts.length === 1 ? parts[0] : parts[1];
  const left = parts.length === 4 ? parts[3] : right;
  return [ems(left), ems(right)];
}

// --- Fonts ---------------------------------------------------------------------------------

type Family = 'Main' | 'Math' | 'AMS' | 'Caligraphic' | 'Fraktur' | 'SansSerif' | 'Script' | 'Typewriter' | 'Size1' | 'Size2' | 'Size3' | 'Size4';
type Face = { family: Family; bold: boolean; italic: boolean };

/** KaTeX's font file for a face, as its stylesheet picks it. */
function fontName({ family, bold, italic }: Face): string {
  switch (family) {
    case 'Main':
      return bold && italic ? 'Main-BoldItalic' : bold ? 'Main-Bold' : italic ? 'Main-Italic' : 'Main-Regular';
    case 'Math':
      return bold ? 'Math-BoldItalic' : 'Math-Italic';
    case 'Caligraphic':
    case 'Fraktur':
      return `${family}-${bold ? 'Bold' : 'Regular'}`;
    case 'SansSerif':
      return bold ? 'SansSerif-Bold' : italic ? 'SansSerif-Italic' : 'SansSerif-Regular';
    default:
      return `${family}-Regular`;
  }
}

/**
 * KaTeX fonts the app leaves out (formulas rarely use them), and the font drawn instead; `bold`
 * thickens its outlines to stand in for a bold face.
 */
export const FONT_STAND_INS: Record<string, { font: string; bold?: boolean }> = {
  'Main-BoldItalic': { font: 'Main-Italic', bold: true },
  'Math-BoldItalic': { font: 'Math-Italic', bold: true },
  'Caligraphic-Bold': { font: 'Caligraphic-Regular', bold: true },
  'Fraktur-Regular': { font: 'Main-Regular' },
  'Fraktur-Bold': { font: 'Main-Bold' },
  'SansSerif-Regular': { font: 'Main-Regular' },
  'SansSerif-Bold': { font: 'Main-Bold' },
  'SansSerif-Italic': { font: 'Main-Italic' },
  'Script-Regular': { font: 'Caligraphic-Regular' },
  'Typewriter-Regular': { font: 'Main-Regular' },
};

type Glyph = { advance: number; bounds: [number, number, number, number] | null; path: string | null };
const glyphs = new Map<string, Glyph | null>();

/** A glyph of one of the app's KaTeX fonts, read from "advance,xMin,yMin,xMax,yMax,outline". */
function glyphIn(font: string, code: number): Glyph | null {
  const key = `${font}:${code}`;
  const known = glyphs.get(key);
  if (known !== undefined) return known;
  const data = MATH_GLYPHS[font]?.[code];
  let glyph: Glyph | null = null;
  if (data !== undefined) {
    const parts = data.split(',');
    glyph =
      parts.length >= 6
        ? { advance: Number(parts[0]), bounds: [Number(parts[1]), Number(parts[2]), Number(parts[3]), Number(parts[4])], path: parts.slice(5).join(',') }
        : { advance: Number(parts[0]), bounds: null, path: null };
  }
  glyphs.set(key, glyph);
  return glyph;
}

/** The glyph for a character in a face: from its font (or the font standing in), else KaTeX's main font. */
function findGlyph(face: Face, code: number): { glyph: Glyph; bold: boolean } | null {
  const tried = new Set<string>();
  for (const wanted of [fontName(face), fontName({ family: 'Main', bold: face.bold, italic: face.italic }), 'Main-Regular', 'AMS-Regular']) {
    const standIn = FONT_STAND_INS[wanted];
    const font = standIn?.font ?? wanted;
    if (tried.has(font)) continue;
    tried.add(font);
    const glyph = glyphIn(font, code);
    if (glyph) return { glyph, bold: standIn?.bold ?? false };
  }
  return null;
}

/** How wide a character none of the fonts have is, in ems: wide for Chinese, Japanese and Korean. */
function fallbackAdvance(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if ((code >= 0x2e80 && code <= 0x9fff) || (code >= 0xac00 && code <= 0xd7af) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff00 && code <= 0xffef)) {
    return 1;
  }
  // An accented letter is about as wide as its letter.
  const base = char.normalize('NFD').codePointAt(0);
  const glyph = base !== undefined && base !== code ? glyphIn('Main-Regular', base) : null;
  return glyph ? glyph.advance / 1000 : 0.6;
}

// --- Layout ---------------------------------------------------------------------------------
// Everything is in ems of the formula's own size (KaTeX's .katex font size), x to the right and
// y down from the baseline, as KaTeX's stylesheet lays its spans out.

type Mark =
  | { kind: 'glyph'; x: number; y: number; size: number; glyph: Glyph; bold: boolean; color: string | null }
  | { kind: 'text'; x: number; y: number; size: number; text: string; face: Face; width: number; color: string | null }
  | { kind: 'rect'; x: number; y: number; width: number; height: number; color: string | null }
  | {
      kind: 'shape';
      x: number;
      y: number;
      width: number;
      height: number;
      /** viewBox → box, as the SVG's preserveAspectRatio says. */
      scaleX: number;
      scaleY: number;
      originX: number;
      originY: number;
      clip: boolean;
      path: string;
      color: string | null;
    }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; width: number; color: string | null };

type Ctx = {
  /** Font size, in ems of the formula. */
  size: number;
  face: Face;
  /** null: the colour of the text around the formula. */
  color: string | null;
  /** text-align inside stacks: 0 left, 0.5 centre, 1 right. */
  align: number;
  /** A font for the children of this span (.delimsizing.mult .delim-size1 > span). */
  childFamily: Family | null;
  /** The width "width: 100%" means here (a stack's width); NaN while the stack is measured. */
  boxWidth: number;
};

/** A laid-out node: its width (margins included) and what to draw, from its left edge and baseline. */
type Box = { width: number; marks: Mark[]; usesBox: boolean };

const EMPTY: Box = { width: 0, marks: [], usesBox: false };

/** KaTeX's size steps (its .sizing classes: size1 … size11). */
const SIZES = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.2, 1.44, 1.728, 2.074, 2.488];

const COLOR = /^(?:#[0-9a-f]{3,8}|[a-z]+)$/i;

/** Font changes, as KaTeX's stylesheet makes them (later rules win). */
const FONT_RULES: [string[], Partial<Face>][] = [
  [['textbf'], { bold: true }],
  [['textit'], { italic: true }],
  [['textrm'], { family: 'Main' }],
  [['textsf'], { family: 'SansSerif' }],
  [['texttt'], { family: 'Typewriter' }],
  [['mathnormal'], { family: 'Math', italic: true }],
  [['mathit'], { family: 'Main', italic: true }],
  [['mathrm'], { italic: false }],
  [['mathbf'], { family: 'Main', bold: true }],
  [['boldsymbol'], { family: 'Math', italic: true, bold: true }],
  [['amsrm', 'mathbb', 'textbb'], { family: 'AMS' }],
  [['mathcal'], { family: 'Caligraphic' }],
  [['mathfrak', 'textfrak'], { family: 'Fraktur' }],
  [['mathboldfrak', 'textboldfrak'], { family: 'Fraktur', bold: true }],
  [['mathtt'], { family: 'Typewriter' }],
  [['mathscr', 'textscr'], { family: 'Script' }],
  [['mathsf', 'textsf'], { family: 'SansSerif' }],
  [['mathboldsf', 'textboldsf'], { family: 'SansSerif', bold: true }],
  [['mathitsf', 'mathsfit', 'textitsf'], { family: 'SansSerif', italic: true }],
  [['mainrm'], { family: 'Main', italic: false }],
];

/** The context inside a node: its font size, font, colour and alignment. */
function enter(node: KNode, parent: Ctx): Ctx {
  const classes = classesOf(node);
  let { size, align } = parent;
  const face: Face = { ...parent.face };
  if (parent.childFamily) face.family = parent.childFamily;

  if (classes.has('katex-sizing') || classes.has('sizing') || classes.has('fontsize-ensurer')) {
    let from = 0;
    let to = 0;
    for (const name of classes) {
      const reset = /^reset-size(\d+)$/.exec(name);
      const set = /^size(\d+)$/.exec(name);
      if (reset) from = Number(reset[1]);
      if (set) to = Number(set[1]);
    }
    if (SIZES[from - 1] && SIZES[to - 1]) size *= SIZES[to - 1] / SIZES[from - 1];
  }

  for (const [names, change] of FONT_RULES) if (names.some((name) => classes.has(name))) Object.assign(face, change);
  if (classes.has('delimsizing')) {
    for (const n of [1, 2, 3, 4]) if (classes.has(`size${n}`)) face.family = `Size${n}` as Family;
  }
  if (classes.has('op-symbol') && classes.has('small-op')) face.family = 'Size1';
  if (classes.has('op-symbol') && classes.has('large-op')) face.family = 'Size2';

  if (classes.has('msupsub') || classes.has('svg-align') || classes.has('col-align-l')) align = 0;
  if (['mfrac', 'op-limits', 'katex-accent', 'mover', 'munder', 'x-arrow', 'col-align-c'].some((name) => classes.has(name))) align = 0.5;
  if (classes.has('col-align-r')) align = 1;

  const color = node.style?.color;
  return {
    size,
    face,
    color: color && COLOR.test(color) ? color : parent.color,
    align,
    childFamily: classes.has('delim-size1') ? 'Size1' : classes.has('delim-size4') ? 'Size4' : null,
    boxWidth: parent.boxWidth,
  };
}

/** Marks moved by (dx, dy). */
function shifted(marks: Mark[], dx: number, dy: number): Mark[] {
  if (dx === 0 && dy === 0) return marks;
  return marks.map((mark) =>
    mark.kind === 'line'
      ? { ...mark, x1: mark.x1 + dx, x2: mark.x2 + dx, y1: mark.y1 + dy, y2: mark.y2 + dy }
      : mark.kind === 'shape'
        ? { ...mark, x: mark.x + dx, y: mark.y + dy, originX: mark.originX + dx, originY: mark.originY + dy }
        : { ...mark, x: mark.x + dx, y: mark.y + dy },
  );
}

function place(node: KNode, ctx: Ctx): Box {
  if (node instanceof dom.SymbolNode) return symbol(node, ctx);
  if (node instanceof dom.Span) return span(node, ctx);
  // A group without a box of its own (KaTeX's DocumentFragment). Shapes are drawn by their boxes.
  if (node instanceof dom.SvgNode || node instanceof dom.PathNode || node instanceof dom.LineNode) return EMPTY;
  return node.children ? flow(node.children, ctx) : EMPTY;
}

/** Nodes side by side on one baseline. */
function flow(nodes: KNode[], ctx: Ctx): Box {
  let x = 0;
  let usesBox = false;
  const marks: Mark[] = [];
  for (const node of nodes) {
    const box = place(node, ctx);
    marks.push(...shifted(box.marks, x, 0));
    x += box.width;
    usesBox ||= box.usesBox;
  }
  return { width: x, marks, usesBox };
}

/** Text in one font: each character's glyph, side by side. */
function symbol(node: KNode, parent: Ctx): Box {
  const ctx = enter(node, parent);
  const style = node.style ?? {};
  const size = ctx.size;
  const marks: Mark[] = [];
  let x = 0;
  for (const char of node.text ?? '') {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x200b) continue; // zero-width space
    const found = findGlyph(ctx.face, code);
    if (found) {
      if (found.glyph.path) marks.push({ kind: 'glyph', x, y: 0, size, glyph: found.glyph, bold: found.bold, color: ctx.color });
      x += (found.glyph.advance / 1000) * size;
    } else if (char.trim()) {
      const width = fallbackAdvance(char) * size;
      marks.push({ kind: 'text', x, y: 0, size, text: char, face: ctx.face, width, color: ctx.color });
      x += width;
    } else {
      x += 0.25 * size;
    }
  }
  // KaTeX puts a symbol's italic correction after it as a right margin (its style can replace it).
  // Padding (a root's room for its sign, when what is under it is one symbol) adds to the margins.
  const italic = (node.italic ?? 0) > 0 ? (node.italic ?? 0) * size : 0;
  const left = (ems(style.marginLeft) + ems(style.paddingLeft)) * size;
  const right = (style.marginRight !== undefined ? ems(style.marginRight) * size : italic) + ems(style.paddingRight) * size;
  const dy = (ems(style.top) - ems(style.bottom)) * size;
  return { width: left + x + right, marks: shifted(marks, left, dy), usesBox: false };
}

/**
 * Classes whose spans are lines KaTeX draws as a bottom border: fraction bars, over- and underlines,
 * \hline, \sout's stroke. Their thickness is in the span's style, or else the stylesheet's (ems).
 */
const RULE_LINES: Record<string, number> = {
  'frac-line': 0,
  'katex-hline': 0,
  'katex-hdashline': 0,
  'overline-line': 0,
  'underline-line': 0,
  'katex-sout': 0.08,
};
/** Thinnest line drawn, in ems (KaTeX's lines are at least 1px). */
const MIN_LINE = 0.04;

/** Padding KaTeX's stylesheet gives these classes, left and right, in ems. */
const CLASS_PADDING: Record<string, [number, number]> = {
  boxpad: [0.3, 0.3],
  'x-arrow-pad': [0.5, 0.5],
  'cd-arrow-pad': [0.27778, 0.55556],
  'cancel-pad': [0.2, 0.2],
  anglpad: [0.03889, 0.03889],
};
/** …and margins. */
const CLASS_MARGIN: Record<string, [number, number]> = {
  'cancel-lap': [-0.2, -0.2],
  'katex-root': [0.2777777778, -0.5555555556],
  angl: [0, 0.03889],
};

function span(node: KNode, parent: Ctx): Box {
  const classes = classesOf(node);
  if (classes.has('katex-strut') || classes.has('pstrut') || classes.has('vlist-s')) return EMPTY;
  const ctx = enter(node, parent);
  const style = node.style ?? {};
  const em = ctx.size;

  const [marginLeft, marginRight] = marginSides(style.margin);
  let left = (style.marginLeft !== undefined ? ems(style.marginLeft) : marginLeft) * em;
  let right = (style.marginRight !== undefined ? ems(style.marginRight) : marginRight) * em;
  let padLeft = ems(style.paddingLeft) * em;
  let padRight = ems(style.paddingRight) * em;
  for (const name of classes) {
    const padding = CLASS_PADDING[name];
    if (padding) {
      padLeft += padding[0] * em;
      padRight += padding[1] * em;
    }
    const margin = CLASS_MARGIN[name];
    if (margin) {
      left += margin[0] * em;
      right += margin[1] * em;
    }
  }

  // Lines and rules: drawn boxes with no content, sitting on the baseline.
  const rule = Object.keys(RULE_LINES).find((name) => classes.has(name));
  if (rule) {
    const width = Number.isNaN(ctx.boxWidth) ? 0 : ctx.boxWidth;
    const set = style.borderBottomWidth !== undefined ? ems(style.borderBottomWidth) : RULE_LINES[rule];
    const thickness = Math.max(set * em, MIN_LINE * em);
    const marks: Mark[] = width > 0 ? [{ kind: 'rect', x: 0, y: -thickness, width, height: thickness, color: ctx.color }] : [];
    return { width: left + width + right, marks: shifted(marks, left, 0), usesBox: true };
  }
  if (classes.has('katex-rule')) {
    const width = ems(style.borderRightWidth) * em;
    const height = ems(style.borderTopWidth) * em;
    const raise = ems(style.bottom) * em;
    return { width: left + width + right, marks: [{ kind: 'rect', x: left, y: -height - raise, width, height, color: ctx.color }], usesBox: false };
  }
  if (classes.has('vertical-separator')) {
    const width = Math.max(ems(style.borderRightWidth) * em, MIN_LINE * em * 0.5);
    const height = ems(style.height) * em;
    const bottom = -ems(style.verticalAlign) * em;
    return {
      width: left + width + right,
      marks: [{ kind: 'rect', x: left, y: bottom - height, width, height, color: ctx.color }],
      usesBox: false,
    };
  }

  let content: Box;
  if (classes.has('vlist-t')) content = stack(node, ctx);
  else if (classes.has('rlap') || classes.has('llap') || classes.has('clap')) content = lap(node, ctx, classes.has('rlap') ? 0 : classes.has('llap') ? 1 : 0.5);
  // Pieces of a brace or a two-headed arrow are drawn below, each over its part of this span.
  else content = flow((node.children ?? []).filter((child) => !hasPieceClass(child)), ctx);

  // The span's own width: set, or "100%" of the stack it is in, or what is in it.
  const fullWidth = classes.has('katex-stretchy') || classes.has('hide-tail');
  let width = content.width + padLeft + padRight;
  let usesBox = content.usesBox;
  if (style.width !== undefined) width = ems(style.width) * em;
  else if (classes.has('nulldelimiter')) width = 0.12 * em; // the room KaTeX's stylesheet gives an empty \left. or a fraction's edge
  else if (fullWidth) {
    width = Number.isNaN(ctx.boxWidth) ? 0 : ctx.boxWidth;
    usesBox = true;
  }
  if (style.minWidth !== undefined) width = Math.max(width, ems(style.minWidth) * em);
  // These take no room: the accent mark over a letter, \not's slash, \rlap and friends.
  if ((classes.has('accent-body') && !classes.has('accent-full')) || classes.has('katex-thinbox')) width = 0;

  // What is in the span starts inside its padding; boxes and shapes are drawn from its edge.
  const height = ems(style.height) * em;
  const marks: Mark[] = [];
  // \colorbox and \fcolorbox: a background behind everything in the box.
  const background = style.backgroundColor;
  if (background && COLOR.test(background) && width > 0 && height > 0) {
    marks.push({ kind: 'rect', x: 0, y: -height, width, height, color: background });
  }
  marks.push(...shifted(content.marks, padLeft, 0));
  if (classes.has('fbox') || classes.has('fcolorbox')) {
    const border = Math.max(ems(style.borderWidth) * em, MIN_LINE * em);
    const color = style.borderColor && COLOR.test(style.borderColor) ? style.borderColor : ctx.color;
    marks.push(
      { kind: 'rect', x: 0, y: -height, width, height: border, color },
      { kind: 'rect', x: 0, y: -border, width, height: border, color },
      { kind: 'rect', x: 0, y: -height, width: border, height, color },
      { kind: 'rect', x: width - border, y: -height, width: border, height, color },
    );
  }
  for (const child of node.children ?? []) {
    if (child instanceof dom.SvgNode) {
      // The shape fills this span; if the span has no width of its own, the stack it is in (whose
      // width is known once the stack is measured).
      let shapeWidth = width;
      if (shapeWidth === 0) {
        shapeWidth = Number.isNaN(ctx.boxWidth) ? 0 : ctx.boxWidth;
        usesBox = true;
      }
      marks.push(...shape(child, 0, -height, shapeWidth, height, ctx));
    } else if (child instanceof dom.Span && hasPieceClass(child)) {
      marks.push(...piece(child, width, height, ctx));
    }
  }

  // position: relative, moved by top / left / bottom.
  const dx = ems(style.left) * em;
  const dy = (ems(style.top) - ems(style.bottom)) * em;
  return { width: left + width + right, marks: shifted(marks, left + dx, dy), usesBox };
}

const PIECES: Record<string, { left: number; width: number }> = {
  'halfarrow-left': { left: 0, width: 0.502 },
  'halfarrow-right': { left: 1 - 0.502, width: 0.502 },
  'brace-left': { left: 0, width: 0.251 },
  'brace-center': { left: 0.25, width: 0.5 },
  'brace-right': { left: 1 - 0.251, width: 0.251 },
};
const hasPieceClass = (node: KNode) => Object.keys(PIECES).some((name) => hasClass(node, name));

/** Half an arrow or part of a brace: placed over part of its stretchy box, from the box's top. */
function piece(node: KNode, boxWidth: number, boxHeight: number, ctx: Ctx): Mark[] {
  const name = Object.keys(PIECES).find((key) => hasClass(node, key)) ?? '';
  const { left, width } = PIECES[name];
  const height = ems(node.style?.height) * ctx.size;
  const svg = node.children?.find((child) => child instanceof dom.SvgNode);
  return svg ? shape(svg, left * boxWidth, -boxHeight, width * boxWidth, height, ctx) : [];
}

/** A stretchy SVG shape (a root sign, arrow, brace, tall bracket, \cancel line) in a box. */
function shape(svg: KNode, x: number, y: number, width: number, height: number, ctx: Ctx): Mark[] {
  const attributes = svg.attributes ?? {};
  // An inline style width ("width:0.471em") wins over the box's.
  const styleWidth = /width:\s*([-\d.]+em)/.exec(attributes.style ?? '')?.[1];
  if (styleWidth) width = ems(styleWidth) * ctx.size;
  const marks: Mark[] = [];
  const view = (attributes.viewBox ?? '').trim().split(/[\s,]+/).map(Number);
  for (const child of svg.children ?? []) {
    if (child instanceof dom.LineNode) {
      const a = child.attributes ?? {};
      const at = (value: string | undefined, size: number) => (value?.endsWith('%') ? (Number(value.slice(0, -1)) / 100) * size : ems(value) * ctx.size);
      marks.push({
        kind: 'line',
        x1: x + at(a.x1, width),
        y1: y + at(a.y1, height),
        x2: x + at(a.x2, width),
        y2: y + at(a.y2, height),
        width: ems(a['stroke-width']) * ctx.size || MIN_LINE * ctx.size,
        color: ctx.color,
      });
    } else if (child instanceof dom.PathNode && view.length === 4 && view[2] > 0 && view[3] > 0) {
      const path = /\sd=(['"])([\s\S]*?)\1/.exec(child.toMarkup?.() ?? '')?.[2];
      if (!path || width <= 0 || height <= 0) continue;
      const [viewX, viewY, viewWidth, viewHeight] = view;
      const [align = 'xMidYMid', fit = 'meet'] = (attributes.preserveAspectRatio ?? 'xMidYMid meet').trim().split(/\s+/);
      let scaleX = width / viewWidth;
      let scaleY = height / viewHeight;
      let offsetX = 0;
      let offsetY = 0;
      if (align !== 'none') {
        const scale = fit === 'slice' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
        scaleX = scaleY = scale;
        const spareX = width - viewWidth * scale;
        const spareY = height - viewHeight * scale;
        offsetX = align.startsWith('xMid') ? spareX / 2 : align.startsWith('xMax') ? spareX : 0;
        offsetY = align.endsWith('YMid') ? spareY / 2 : align.endsWith('YMax') ? spareY : 0;
      }
      marks.push({
        kind: 'shape',
        x,
        y,
        width,
        height,
        scaleX,
        scaleY,
        originX: x + offsetX - viewX * scaleX,
        originY: y + offsetY - viewY * scaleY,
        clip: fit === 'slice',
        path,
        color: ctx.color,
      });
    }
  }
  return marks;
}

/**
 * A stack (KaTeX's "vlist"): fractions, scripts, limits, accents, matrix columns. Each item sits
 * on its own baseline, KaTeX's offset (top) plus a strut (pstrut) from the stack's baseline; all are
 * aligned in a column as wide as the widest.
 */
function stack(node: KNode, ctx: Ctx): Box {
  const row = node.children?.find((child) => hasClass(child, 'vlist-r'));
  const column = row?.children?.find((child) => hasClass(child, 'vlist'));
  const items = (column?.children ?? []).map((wrapper) => {
    const inner = enter(wrapper, ctx);
    const style = wrapper.style ?? {};
    const parts = wrapper.children ?? [];
    const strut = parts.find((part) => hasClass(part, 'pstrut'));
    const content = parts.filter((part) => part !== strut);
    return {
      inner,
      content,
      baseline: (ems(style.top) + ems(strut?.style?.height)) * inner.size,
      left: ems(style.marginLeft) * inner.size,
      right: ems(style.marginRight) * inner.size,
      box: flow(content, { ...inner, boxWidth: Number.NaN }),
    };
  });
  const width = Math.max(0, ...items.map((item) => item.left + item.box.width + item.right));
  const marks: Mark[] = [];
  for (const item of items) {
    const room = width - item.left - item.right;
    // Lines and shapes as wide as the stack are laid out again, now that its width is known.
    const box = item.box.usesBox ? flow(item.content, { ...item.inner, boxWidth: room }) : item.box;
    const x = item.left + Math.max(0, room - box.width) * item.inner.align;
    marks.push(...shifted(box.marks, x, item.baseline));
  }
  return { width, marks, usesBox: false };
}

/** \rlap, \llap, \clap: what is inside takes no room; it starts, ends or is centred where it is. */
function lap(node: KNode, ctx: Ctx, anchor: number): Box {
  const marks: Mark[] = [];
  for (const child of node.children ?? []) {
    if (!hasClass(child, 'katex-inner')) continue;
    const inner = span(child, ctx);
    marks.push(...shifted(inner.marks, -inner.width * anchor, 0));
  }
  return { width: 0, marks, usesBox: false };
}

// --- Pictures --------------------------------------------------------------------------------

type Piece = { width: number; height: number; depth: number; marks: Mark[] };

/** A long formula in a line of text is cut into pieces no wider than this (ems of the formula), to wrap. */
const MAX_PIECE_WIDTH = 12;

/** The formula laid out by KaTeX, as pieces a line can break between (one piece when displayed). */
function layout(latex: string, display: boolean): Piece[] | null {
  let tree: KNode;
  try {
    tree = internals.__renderToHTMLTree(latex, {
      displayMode: display,
      throwOnError: true,
      trust: false,
      strict: 'ignore',
      maxSize: 40,
      maxExpand: 500,
      // Copied for every formula, so a \def in one can't leak into the next.
      macros: { ...MATH_MACROS },
    });
  } catch {
    return null;
  }
  const html = findClass(tree, 'katex-html');
  if (!html) return null;
  const ctx: Ctx = {
    size: 1,
    face: { family: 'Main', bold: false, italic: false },
    color: null,
    align: display ? 0.5 : 0,
    childFamily: null,
    boxWidth: Number.NaN,
  };
  // KaTeX splits the formula into parts a line may break between; a displayed one never breaks.
  const pieces: Piece[] = [];
  let current: Piece | null = null;
  for (const part of html.children ?? []) {
    const tag = hasClass(part, 'katex-tag');
    if (!hasClass(part, 'katex-base') && !tag) continue;
    const box = span(part, ctx);
    const gap = tag ? 1 : 0;
    const height = part.height ?? 0;
    const depth = part.depth ?? 0;
    if (current && (display || tag || current.width + gap + box.width <= MAX_PIECE_WIDTH)) {
      current.marks.push(...shifted(box.marks, current.width + gap, 0));
      current.width += gap + box.width;
      current.height = Math.max(current.height, height);
      current.depth = Math.max(current.depth, depth);
    } else {
      current = { width: box.width, height, depth, marks: box.marks };
      pieces.push(current);
    }
  }
  return pieces.length ? pieces : null;
}

function findClass(node: KNode, name: string): KNode | null {
  if (hasClass(node, name)) return node;
  for (const child of node.children ?? []) {
    const found = findClass(child, name);
    if (found) return found;
  }
  return null;
}

/** A number for the SVG: in thousandths of an em, at most one decimal. */
const n = (value: number) => String(Math.round(value * 10000) / 10);

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeText = (text: string) => text.replace(/[&<>"']/g, (char) => ESCAPES[char]);

/** Extra room around the drawing (ems of the formula), so antialiased edges aren't cut. */
const PAD = 0.04;
/** How much thicker a stand-in for a bold face is drawn, in thousandths of an em of its size. */
const BOLD_STROKE = 34;

/** A piece as an SVG, with the room its ink needs. */
function draw(piece: Piece): MathPicture {
  let minX = 0;
  let maxX = piece.width;
  let minY = -piece.height;
  let maxY = piece.depth;
  const grow = (x1: number, y1: number, x2: number, y2: number) => {
    minX = Math.min(minX, x1);
    maxX = Math.max(maxX, x2);
    minY = Math.min(minY, y1);
    maxY = Math.max(maxY, y2);
  };
  const defs: string[] = [];
  const body: string[] = [];
  const fill = (color: string | null) => (color ? ` fill="${color}"` : '');
  for (const mark of piece.marks) {
    if (mark.kind === 'glyph') {
      const [xMin, yMin, xMax, yMax] = mark.glyph.bounds ?? [0, 0, 0, 0];
      const scale = mark.size / 1000;
      const extra = mark.bold ? BOLD_STROKE / 2 : 0;
      grow(mark.x + (xMin - extra) * scale, mark.y - (yMax + extra) * scale, mark.x + (xMax + extra) * scale, mark.y - (yMin - extra) * scale);
      const stroke = mark.bold ? ` stroke="${mark.color ?? INK}" stroke-width="${BOLD_STROKE}" stroke-linejoin="round"` : '';
      body.push(`<path transform="matrix(${mark.size} 0 0 ${-mark.size} ${n(mark.x)} ${n(mark.y)})"${fill(mark.color)}${stroke} d="${mark.glyph.path}"/>`);
    } else if (mark.kind === 'text') {
      grow(mark.x, mark.y - 0.8 * mark.size, mark.x + mark.width, mark.y + 0.25 * mark.size);
      const family = mark.face.family === 'SansSerif' ? 'sans-serif' : mark.face.family === 'Typewriter' ? 'monospace' : 'serif';
      body.push(
        `<text x="${n(mark.x)}" y="${n(mark.y)}" font-size="${n(mark.size)}" font-family="${family}"` +
          `${mark.face.italic ? ' font-style="italic"' : ''}${mark.face.bold ? ' font-weight="bold"' : ''}${fill(mark.color)}>${escapeText(mark.text)}</text>`,
      );
    } else if (mark.kind === 'rect') {
      grow(mark.x, mark.y, mark.x + mark.width, mark.y + mark.height);
      body.push(`<rect x="${n(mark.x)}" y="${n(mark.y)}" width="${n(mark.width)}" height="${n(mark.height)}"${fill(mark.color)}/>`);
    } else if (mark.kind === 'line') {
      grow(Math.min(mark.x1, mark.x2), Math.min(mark.y1, mark.y2), Math.max(mark.x1, mark.x2), Math.max(mark.y1, mark.y2));
      body.push(
        `<line x1="${n(mark.x1)}" y1="${n(mark.y1)}" x2="${n(mark.x2)}" y2="${n(mark.y2)}" stroke="${mark.color ?? INK}" stroke-width="${n(mark.width)}"/>`,
      );
    } else {
      grow(mark.x, mark.y, mark.x + mark.width, mark.y + mark.height);
      const transform = `matrix(${mark.scaleX * 1000} 0 0 ${mark.scaleY * 1000} ${n(mark.originX)} ${n(mark.originY)})`;
      if (mark.clip) {
        const id = `c${defs.length}`;
        defs.push(`<clipPath id="${id}"><rect x="${n(mark.x)}" y="${n(mark.y)}" width="${n(mark.width)}" height="${n(mark.height)}"/></clipPath>`);
        body.push(`<g clip-path="url(#${id})"><path transform="${transform}"${fill(mark.color)} d="${mark.path.replace(/\s+/g, ' ').trim()}"/></g>`);
      } else {
        body.push(`<path transform="${transform}"${fill(mark.color)} d="${mark.path.replace(/\s+/g, ' ').trim()}"/>`);
      }
    }
  }
  minX -= PAD;
  maxX += PAD;
  minY -= PAD;
  maxY += PAD;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${n(minX)} ${n(minY)} ${n(maxX - minX)} ${n(maxY - minY)}">` +
    (defs.length ? `<defs>${defs.join('')}</defs>` : '') +
    `<g fill="${INK}">${body.join('')}</g></svg>`;
  return { svg, width: (maxX - minX) * MATH_SCALE, height: (maxY - minY) * MATH_SCALE, descent: maxY * MATH_SCALE };
}

// Cards and lists show the same formulas again and again: lay each out once.
const pictures = new Map<string, MathPicture[] | null>();
const CACHE_LIMIT = 400;

/**
 * A formula as pictures: one when displayed (on its own line); in a line of text, one for a short
 * formula and a few for a long one, so the line can wrap between them. Null if KaTeX can't read it.
 */
export function mathPictures(latex: string, display: boolean): MathPicture[] | null {
  const key = `${display ? 'D' : 'I'}${latex}`;
  if (pictures.has(key)) return pictures.get(key) ?? null;
  const pieces = layout(latex, display);
  const result = pieces ? pieces.map(draw) : null;
  if (pictures.size >= CACHE_LIMIT) pictures.delete(pictures.keys().next().value as string);
  pictures.set(key, result);
  return result;
}

/** The picture in a colour (the text's), as SVG. */
export function mathPictureSvg(picture: MathPicture, color: string): string {
  return picture.svg.split(INK).join(COLOR.test(color) || /^rgba?\([\d\s.,%]+\)$/.test(color) ? color : '#000000');
}
