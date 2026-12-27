// A text box on the native handwriting page is written with the note's formatting (rich-text.ts):
// headings, **bold**, lists, to-dos, indents, alignment, boxes, dividing lines. The page draws it in
// Kotlin (RichText in modules/ink-canvas), from the lines worked out here, so the Markdown is read
// in one place only and the page needs no parser of its own.

import { listMarker, parseRichText, type Block, type BoxKind, type EnvKind, type Span } from '@/lib/rich-text';

/** How a piece of words looks, as bits. RichText.kt reads the same numbers. */
export const RICH_BOLD = 1;
export const RICH_ITALIC = 2;
export const RICH_UNDERLINE = 4;
export const RICH_STRIKE = 8;
export const RICH_HIGHLIGHT = 16;
export const RICH_CODE = 32;
/** The words of a link to another note. */
export const RICH_LINK = 64;
/** Shown lighter: a ticked to-do's words. */
export const RICH_FADED = 128;

/** Some words and how they look (the bits above, added together). */
export type InkRichPiece = [text: string, style: number];

/** One line of the text (a paragraph: it wraps on the page). */
export type InkRichLine = {
  /** A heading, 1 to 4. */
  h?: 1 | 2 | 3 | 4;
  /** A dividing line across the box. */
  rule?: true;
  a?: 'center' | 'right';
  /** Steps of indent (two spaces each, as written). */
  i?: number;
  /**
   * What stands in front of a list item: "•", "3.", "C.", a box to tick ("[ ]", or "[x]" ticked),
   * or "✓" / "✗" in a box of advantages or limitations.
   */
  m?: string;
  /** Inside a box: which kind. */
  b?: BoxKind;
  s: InkRichPiece[];
};

const ENV_TITLES: Record<EnvKind, string> = {
  definition: 'Definition',
  theorem: 'Theorem',
  lemma: 'Lemma',
  proposition: 'Proposition',
  corollary: 'Corollary',
  remark: 'Remark',
  proof: 'Proof',
  example: 'Example',
  exercise: 'Exercise',
  hint: 'Hint',
  solution: 'Solution',
  answer: 'Answer',
  summary: 'Summary',
  references: 'References',
};

function spanStyle(span: Span): number {
  return (
    (span.bold ? RICH_BOLD : 0) |
    (span.italic ? RICH_ITALIC : 0) |
    (span.underline ? RICH_UNDERLINE : 0) |
    (span.strike ? RICH_STRIKE : 0) |
    (span.highlight ? RICH_HIGHLIGHT : 0) |
    (span.code ? RICH_CODE : 0) |
    (span.link ? RICH_LINK : 0)
  );
}

/** The words of a line as pieces (a mark has none), each with `extra` added; pieces that look the same are joined. */
function pieces(spans: Span[], extra = 0): InkRichPiece[] {
  const out: InkRichPiece[] = [];
  for (const span of spans) {
    if (!span.text) continue;
    const style = spanStyle(span) | extra;
    const last = out.at(-1);
    if (last && last[1] === style) last[0] += span.text;
    else out.push([span.text, style]);
  }
  return out;
}

const HEADINGS = { h1: 1, h2: 2, h3: 3, h4: 4 } as const;

/**
 * The lines of a text box as the native page draws them. Blank lines at the end are left out; an
 * empty list means there is nothing to show (the box goes).
 */
export function inkRichLines(text: string): InkRichLine[] {
  const out: InkRichLine[] = [];
  const add = (blocks: Block[], box?: BoxKind) => {
    for (const block of blocks) {
      const place: Omit<InkRichLine, 's'> = {
        ...(block.align === 'center' || block.align === 'right' ? { a: block.align } : {}),
        ...(block.indent ? { i: block.indent } : {}),
        ...(box ? { b: box } : {}),
      };
      switch (block.type) {
        case 'h1':
        case 'h2':
        case 'h3':
        case 'h4':
          out.push({ ...place, h: HEADINGS[block.type], s: pieces(block.spans) });
          break;
        case 'rule':
          out.push({ ...place, rule: true, s: [] });
          break;
        case 'blank':
          out.push({ ...place, s: [] });
          break;
        case 'bullet': {
          const done = block.check?.done === true;
          const m = block.check ? (done ? '[x]' : '[ ]') : box === 'good' ? '✓' : box === 'bad' ? '✗' : '•';
          out.push({ ...place, m, s: pieces(block.spans, done ? RICH_FADED | RICH_STRIKE : 0) });
          break;
        }
        case 'number':
          out.push({ ...place, m: `${listMarker(block)}.`, s: pieces(block.spans) });
          break;
        case 'box': {
          const kind = block.box ?? 'note';
          const title = pieces(block.spans, RICH_BOLD);
          if (title.length > 0) out.push({ ...place, b: kind, s: title });
          add(block.children ?? [], kind);
          break;
        }
        case 'env': {
          const name = ENV_TITLES[block.env ?? 'remark'];
          const title = pieces(block.spans, RICH_BOLD);
          out.push({ ...place, b: 'note', s: [[title.length > 0 ? `${name}: ` : name, RICH_BOLD], ...title] });
          add(block.children ?? [], 'note');
          break;
        }
        case 'table':
          for (const [k, row] of [...(block.header ? [block.header] : []), ...(block.rows ?? [])].entries()) {
            const header = Boolean(block.header) && k === 0;
            const line: InkRichPiece[] = [];
            row.forEach((cell, c) => {
              if (c > 0) line.push([' │ ', 0]);
              line.push(...pieces(cell.map((s) => (s.text === '\n' ? { ...s, text: ' ' } : s)), header ? RICH_BOLD : 0));
            });
            out.push({ ...place, s: line });
          }
          break;
        case 'code':
          for (const line of (block.code ?? '').split('\n')) out.push({ ...place, s: line ? [[line, RICH_CODE]] : [] });
          break;
        case 'math':
          out.push({ ...place, a: 'center', s: pieces(block.spans, RICH_ITALIC) });
          break;
        case 'diagram':
          out.push({ ...place, s: [['Diagram', RICH_ITALIC], ...(block.spans.length > 0 ? [[': ', RICH_ITALIC] as InkRichPiece] : []), ...pieces(block.spans, RICH_ITALIC)] });
          break;
        case 'image':
          out.push({ ...place, s: [['Image', RICH_ITALIC]] });
          break;
        default:
          out.push({ ...place, s: pieces(block.spans) });
      }
    }
  };
  add(parseRichText(text));
  while (out.length > 0 && isBlank(out[out.length - 1])) out.pop();
  return out;
}

const isBlank = (line: InkRichLine) => line.s.length === 0 && !line.rule && !line.m && !line.b;

/**
 * What the native page is given for a text box typed as `t`: the text and its lines to draw (`r`,
 * as JSON). With nothing to show it is emptied, which deletes the box.
 */
export function withRichLines(t: string): { t: string; r?: string } {
  const lines = inkRichLines(t);
  return lines.length === 0 ? { t: '' } : { t, r: JSON.stringify(lines) };
}
