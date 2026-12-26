// Copied from mobile/src/lib/rich-text.ts by scripts/copy-app-files.ts. Don't change it here: change
// the app's file, then run npm run share:copy.
// Light formatting for card answers, stored as plain text with simple marks
// (a small part of Markdown, so it stays readable and the AI can write it too):
//
//   # Heading        ## Subheading      ### Heading 3      #### Heading 4
//   - bullet         1. numbered       A. lettered (a. too)
//   - [ ] to do      - [x] done        a checklist: in a note the student ticks an item by tapping
//                                      its box (an AI app can write one, or tick an item, too)
//     - indented     two spaces in front of a line indent it one step (up to six)
//   ---              a dividing line, on a line of its own ("***" and "___" too)
//   **bold**   *italic*   __underline__   ~~struck through~~   ==highlight==   `code`
//   | Name | Meaning |      a table: lines starting with "|";
//   |---|---|               a |---| line under the first row makes it the header
//   | cell | cell |
//
//   :::good Advantages      a box: "good" (green ✓ list), "bad" (red ✗ list) or "note" (purple).
//   - point                 Its bullets show as ✓ or ✗. Boxes next to each other sit side by side
//   :::                     on wide screens.
//
//   :::center               lines in the middle of the page (":::right": at the right). The
//   # Title                 closing ::: ends them. ":::left" inside one puts lines back at the left.
//   :::
//
//   :::diagram Caption      a diagram drawn as SVG (usually written by an AI app).
//   <svg viewBox="0 0 600 400">…</svg>       A bare <svg>…</svg> or a ```svg fence works too.
//   :::
//
//   :::image 1b2c…          one of the note's attached images, shown right here (one line, no
//                           closing :::). The id is the attachment's (as AI apps get it from upload_image).
//
//   {#Binary search}        a mark: a place the student can jump back to (the reader lists them at
//   {#}                     its side). The name is optional: "{#}" is named after the words around it.
//                           Put in front of the words it marks, or at the end of a heading's line.
//
//   [[1990 history]]        a link to another of the student's notes, by its title: tapped, the app
//   [[India history#1990]]  opens it (at that section). "[[Title|words]]" shows other words, and
//   [[#Causes]]             "[[#Section]]" goes to a section of the same note.
//
// Maths and textbook structure (typeset by the textbook reader, components/textbook):
//
//   $x^2$  \(x^2\)            inline maths (see math-text.ts for the $ rules)
//   $$ … $$   \[ … \]         a displayed equation, on its own lines; ```math fences and
//                             \begin{align}…\end{align} (or gather, equation) work too
//   ```python … ```           code
//
//   :::definition Derivative  academic blocks: definition, theorem, lemma, proposition,
//   …                         corollary, remark, proof, example (a worked example), exercise
//   :::                       ("[easy]", "[medium]" or "[hard]" before its title), hint,
//                             solution, answer, summary and references.

import { latexToText, mendLatex, nextInlineMath, splitInlineMath } from './math-text.ts';

export type SpanStyle = { bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; highlight?: boolean; code?: boolean };

/**
 * A mark ("{#name}") in the text. `index` counts the marks in reading order from 0 (set by
 * parseRichText; -1 from parseInline alone). `line` is the line of the text it is on, and `nth`
 * which of that line's marks it is, so it can be found again to rename or remove it (see marks.ts).
 * `label` is its name, or for "{#}" the words after it (or around it).
 */
export type SpanMark = { label: string; named: boolean; index: number; line: number; nth: number };

/**
 * A piece of a line. Inline maths has its LaTeX in `math` (and `display` for $$…$$ inside a
 * line); its `text` is a plain-text reading of it, for places that can't typeset. A mark has no
 * text of its own. A note link's `text` is the words it shows.
 */
export type Span = SpanStyle & { text: string; math?: string; display?: boolean; mark?: SpanMark; link?: NoteLink };

/** A mark as it is written: "{#" then a name of up to 80 characters (no braces, "|" or line breaks), then "}". */
export const MARK_TOKEN = /\{#([^{}|\n]{0,80})\}/g;

/**
 * A link to another of the student's notes ("[[1990 history]]"). `target` is all that is written
 * before any "|": the note's title, then "#" and a section in it. `note` and `section` are that
 * split at the first "#" ('' as `note`: the same note). A title with "#" in it ("C# basics") is
 * looked for whole first (see data/notes.ts findLinkedNote).
 */
export type NoteLink = { target: string; note: string; section: string | null };

/** A note link as written: "[[", up to 300 characters (no brackets or line breaks), "]]". */
export const NOTE_LINK = /\[\[([^[\]\n]{1,300})\]\]/g;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** What the inside of a note link ("Title#Section|words") goes to, and the words it shows. */
export function readNoteLink(inside: string): { link: NoteLink; text: string } {
  const bar = inside.indexOf('|');
  const target = oneLine(bar === -1 ? inside : inside.slice(0, bar));
  const words = bar === -1 ? '' : oneLine(inside.slice(bar + 1));
  const hash = target.indexOf('#');
  const note = oneLine(hash === -1 ? target : target.slice(0, hash));
  const section = hash === -1 ? null : oneLine(target.slice(hash + 1)) || null;
  return { link: { target, note, section }, text: words || (note && section ? `${note} › ${section}` : note || section || target) };
}

/**
 * A note link as written: to a note by its title (and a section in it), showing `words`. They're
 * written after "|" only when the link wouldn't show them anyway (a title with "#" in it, "C# basics",
 * would show as "C › basics").
 */
export function noteLinkToken(title: string, { section = null, words = null }: { section?: string | null; words?: string | null } = {}): string {
  const safe = (text: string) => oneLine(text.replace(/[[\]|]+/g, ' '));
  const target = `${safe(title)}${section ? `#${safe(section)}` : ''}`;
  const shown = words ? safe(words) : section ? `${safe(title)} › ${safe(section)}` : safe(title);
  return `[[${target}${shown && shown !== readNoteLink(target).text ? `|${shown}` : ''}]]`;
}

/** The text with its note links as the words they show (for places that show text as it is written). */
export const withLinksAsWords = (text: string) =>
  text.includes('[[') ? text.replace(NOTE_LINK, (_, inside: string) => readNoteLink(inside).text) : text;

/**
 * The marks parseInline finds in one line, left to right, where they are in it: those inside a
 * formula or `code` are only text. Which of a line's marks is which (SpanMark.nth) counts these.
 */
export function lineMarkTokens(line: string): { start: number; end: number; label: string }[] {
  let masked = line;
  const hide = (start: number, end: number) => {
    masked = masked.slice(0, start) + '\u0001'.repeat(end - start) + masked.slice(end);
  };
  for (let at = 0; ; ) {
    const found = nextInlineMath(line, at);
    if (!found) break;
    hide(found.start, found.end);
    at = found.end;
  }
  for (const code of masked.matchAll(/`[^`\n]+`/g)) hide(code.index, code.index + code[0].length);
  // A mark written inside a note link is part of its words.
  for (const link of masked.matchAll(NOTE_LINK)) hide(link.index, link.index + link[0].length);
  return [...masked.matchAll(MARK_TOKEN)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    label: line.slice(m.index + 2, m.index + m[0].length - 1).replace(/\s+/g, ' ').trim(),
  }));
}

/** The text without its marks (for places that show it as it is written, such as a Cornell cue or a flashcard). */
export function withoutMarks(text: string): string {
  if (!text.includes('{#')) return text;
  return text
    .split('\n')
    .map((line) => {
      let out = line;
      // Last first, so the places of the others don't move; "Binary search {#}" loses its space too.
      for (const t of lineMarkTokens(line).reverse()) {
        const before = out.slice(0, t.start);
        const after = out.slice(t.end);
        out = before.endsWith(' ') && (after === '' || after.startsWith(' ')) ? before.slice(0, -1) + after : before + after;
      }
      return out;
    })
    .join('\n');
}

/** A mark as it is written, with a name (or none: "{#}"). Braces, "|" and line breaks can't be in a name. */
export function markToken(label = ''): string {
  const name = label.replace(/[{}|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).trim();
  return `{#${name}}`;
}

export type BlockType =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'bullet'
  | 'number'
  | 'paragraph'
  | 'blank'
  | 'rule'
  | 'table'
  | 'box'
  | 'diagram'
  | 'image'
  | 'math'
  | 'code'
  | 'env';
/** Textbook blocks (":::definition …"). */
export type EnvKind =
  | 'definition'
  | 'theorem'
  | 'lemma'
  | 'proposition'
  | 'corollary'
  | 'remark'
  | 'proof'
  | 'example'
  | 'exercise'
  | 'hint'
  | 'solution'
  | 'answer'
  | 'summary'
  | 'references';
export type Difficulty = 'easy' | 'medium' | 'hard';
/** good = advantages (✓), bad = limitations (✗), note = anything else worth boxing. */
export type BoxKind = 'good' | 'bad' | 'note';
/** One table row: each cell is a list of styled pieces, like a line of text. */
export type TableRow = Span[][];
export type Block = {
  type: BlockType;
  spans: Span[];
  number?: number;
  /** Tables only: the header row (when there is a |---| line), then the other rows. */
  header?: TableRow;
  rows?: TableRow[];
  /** Boxes only: which kind, and what's inside. Its title is in `spans`. */
  box?: BoxKind;
  children?: Block[];
  /** Diagrams only: the SVG as written (cleaned before it is shown), and its caption in `spans`. */
  svg?: string;
  /** Images only: the attached image's id. */
  imageRef?: string;
  /** Displayed equations only: the LaTeX. */
  math?: string;
  /** Code only: the code as written, and its language if named. */
  code?: string;
  lang?: string;
  /** Textbook blocks only: which kind (title in `spans`, content in `children`). */
  env?: EnvKind;
  /** Exercises only, when the title says. */
  difficulty?: Difficulty;
  /** Checklist items only ("- [ ] …", "- [x] …", a bullet with a box). */
  check?: BlockCheck;
  /** Lettered list items only ("A. …", "b. …"): the letter, as written. `number` counts from it (A = 1). */
  letter?: string;
  /** How many steps in the line is indented (two spaces each, up to INDENT_MAX); absent = none. */
  indent?: number;
  /** Lines in a ":::center" or ":::right" block; absent = at the left. */
  align?: Align;
};

/** Where lines sit across the page. 'left' only marks lines a ":::left" block puts back at the left. */
export type Align = 'left' | 'center' | 'right';

/** The most steps a line can be indented. */
export const INDENT_MAX = 6;
/** One step of indent, as written: two spaces. */
export const INDENT_STEP = '  ';

/**
 * A checklist item: whether it is ticked, which of the text's items it is in reading order (from 0,
 * set by parseRichText), and the line of the text it is on (to tick it there, see toggleCheckLine).
 */
export type BlockCheck = { done: boolean; index: number; line: number };

/** A checklist item as written: "- [ ] words" or "- [x] words" ("[X]" and "• [ ]" too). */
const CHECK_LINE = /^[-•] \[([ xX])\](?: (.*))?$/;

const ENV_KINDS: Record<string, EnvKind> = {
  definition: 'definition',
  defn: 'definition',
  theorem: 'theorem',
  thm: 'theorem',
  lemma: 'lemma',
  proposition: 'proposition',
  prop: 'proposition',
  corollary: 'corollary',
  remark: 'remark',
  proof: 'proof',
  example: 'example',
  exercise: 'exercise',
  exercises: 'exercise',
  problem: 'exercise',
  problems: 'exercise',
  practice: 'exercise',
  hint: 'hint',
  solution: 'solution',
  answer: 'answer',
  answers: 'answer',
  summary: 'summary',
  references: 'references',
  bibliography: 'references',
};

/** "[hard] Limits" → { difficulty: 'hard', title: 'Limits' }; "(Easy)" at the end works too. */
function splitDifficulty(title: string): { difficulty?: Difficulty; title: string } {
  const named = (word: string): Difficulty => {
    const w = word.toLowerCase();
    return w === 'easy' ? 'easy' : w === 'medium' ? 'medium' : 'hard';
  };
  const front = /^\[(easy|medium|hard|challenging|challenge)\]\s*(.*)$/i.exec(title);
  if (front) return { difficulty: named(front[1]), title: front[2] };
  const back = /^(.*?)\s*[([](easy|medium|hard|challenging|challenge)[)\]]$/i.exec(title);
  if (back) return { difficulty: named(back[2]), title: back[1] };
  return { title };
}

const BOX_KINDS: Record<string, BoxKind> = {
  good: 'good',
  pros: 'good',
  advantages: 'good',
  bad: 'bad',
  cons: 'bad',
  limitations: 'bad',
  note: 'note',
  info: 'note',
  key: 'note',
  tip: 'note',
};

/** ":::good Advantages" → { name: 'good', title: 'Advantages' }. */
const FENCE_OPEN = /^:::\s*([a-z]+)\b\s*(.*)$/i;
const isFenceClose = (line: string) => line.trim() === ':::';

/** ":::image <id>": a whole line naming one of the note's images. */
const IMAGE_LINE = /^:::\s*image\s+([A-Za-z0-9-]{1,100})\s*$/i;
const imageRefOf = (line: string) => IMAGE_LINE.exec(line.trim())?.[1] ?? null;

/** The image ids the text shows in place (":::image <id>" lines), in order. */
export function imageRefs(text: string): string[] {
  return text
    .split('\n')
    .map(imageRefOf)
    .filter((ref): ref is string => ref !== null);
}

/** The text without the ":::image" lines for these ids (when the images are taken off the note). */
export function removeImageRefs(text: string, refs: string[]): string {
  if (refs.length === 0) return text;
  const gone = new Set(refs);
  return text
    .split('\n')
    .filter((line) => {
      const ref = imageRefOf(line);
      return ref === null || !gone.has(ref);
    })
    .join('\n');
}

/** The <svg>…</svg> part of some text, or null if there isn't a whole one. */
export function extractSvg(text: string): string | null {
  const start = text.search(/<svg[\s>]/i);
  const end = text.toLowerCase().lastIndexOf('</svg>');
  if (start === -1 || end < start) return null;
  return text.slice(start, end + '</svg>'.length);
}

// Order matters: `code` first, so marks inside it stay as written; then a place mark ({#…}); ** before
// *, so bold isn't read as two italics.
const INLINE = /`([^`\n]+)`|\{#([^{}|\n]{0,80})\}|\[\[([^[\]\n]{1,300})\]\]|\*\*(.+?)\*\*|__(.+?)__|==(.+?)==|~~(.+?)~~|\*([^*\s][^*]*?)\*/;

// While marks are read, each formula stands in as \u0001<n>\u0002, so a "*" or "_" inside the
// maths can't be taken for a mark.
const FORMULA = /\u0001(\d+)\u0002/;
const FORMULAS = /\u0001(\d+)\u0002/g;
type Formula = { math: string; display?: boolean };

/**
 * Splits one line into styled pieces. Marks can be nested, e.g. **bold ==and highlighted==**.
 * Inline maths ($…$, \(…\)) becomes its own piece, keeping the styles around it. `line` is the
 * line of the text this is on (for the marks in it); parseRichText passes it.
 */
export function parseInline(written: string, style: SpanStyle = {}, line = -1): Span[] {
  const text = mendLatex(written);
  if (!text.includes('$') && !text.includes('\\(')) return parseMarks(text, style, [], line);
  const formulas: Formula[] = [];
  let masked = '';
  for (const piece of splitInlineMath(text)) {
    if ('math' in piece) {
      masked += `\u0001${formulas.length}\u0002`;
      formulas.push(piece);
    } else {
      masked += piece.text;
    }
  }
  return parseMarks(masked, style, formulas, line);
}

/** Text with the formulas put back as plain text (for a mark's name). */
const unmask = (text: string, formulas: Formula[]) =>
  formulas.length === 0 ? text : text.replace(FORMULAS, (_, n: string) => latexToText(formulas[Number(n)]?.math ?? ''));

/** Text with the formulas put back as they were written (for a note link's title). */
const unmaskWritten = (text: string, formulas: Formula[]) =>
  formulas.length === 0
    ? text
    : text.replace(FORMULAS, (_, n: string) => {
        const f = formulas[Number(n)];
        return f ? (f.display ? `$$${f.math}$$` : `$${f.math}$`) : '';
      });

function parseMarks(text: string, style: SpanStyle, formulas: Formula[], line: number): Span[] {
  const spans: Span[] = [];
  const plain = (part: string) => {
    let rest = part;
    for (let m = FORMULA.exec(rest); m && formulas.length > 0; m = FORMULA.exec(rest)) {
      if (m.index > 0) spans.push({ ...style, text: rest.slice(0, m.index) });
      const formula = formulas[Number(m[1])];
      spans.push({ ...style, text: latexToText(formula.math), math: formula.math, ...(formula.display ? { display: true } : {}) });
      rest = rest.slice(m.index + m[0].length);
    }
    if (rest) spans.push({ ...style, text: rest });
  };
  let rest = text;
  while (rest.length > 0) {
    const match = INLINE.exec(rest);
    if (!match) {
      plain(rest);
      break;
    }
    if (match.index > 0) plain(rest.slice(0, match.index));
    const [, code, mark, link, bold, underline, highlight, strike, italic] = match;
    if (code !== undefined) spans.push({ ...style, text: code, code: true });
    else if (mark !== undefined) {
      const label = unmask(mark, formulas).replace(/\s+/g, ' ').trim();
      spans.push({ text: '', mark: { label, named: label !== '', index: -1, line, nth: 0 } });
    } else if (link !== undefined) {
      spans.push({ ...style, text: readNoteLink(unmask(link, formulas)).text, link: readNoteLink(unmaskWritten(link, formulas)).link });
    } else if (bold !== undefined) spans.push(...parseMarks(bold, { ...style, bold: true }, formulas, line));
    else if (underline !== undefined) spans.push(...parseMarks(underline, { ...style, underline: true }, formulas, line));
    else if (highlight !== undefined) spans.push(...parseMarks(highlight, { ...style, highlight: true }, formulas, line));
    else if (strike !== undefined) spans.push(...parseMarks(strike, { ...style, strike: true }, formulas, line));
    else spans.push(...parseMarks(italic, { ...style, italic: true }, formulas, line));
    rest = rest.slice(match.index + match[0].length);
  }
  return spans;
}

const BLOCK_PREFIX = /^(#{1,4} |[-•] \[[ xX]\] |- |• |\d+\. |[A-Za-z]\. )/;

const isTableLine = (line: string) => line.trim().startsWith('|');

/** The |---|:---:| line under a table's header. */
function isTableDivider(line: string): boolean {
  const t = line.trim();
  return t.includes('|') && t.includes('-') && /^[\s|:-]+$/.test(t);
}

/**
 * "| a | b |" -> ["a", "b"]. A "|" inside a formula ("$|x|$") or a note link ("[[Title|words]]")
 * doesn't split cells.
 */
function tableCells(line: string): string[] {
  let inner = line.trim();
  if (inner.startsWith('|')) inner = inner.slice(1);
  if (inner.endsWith('|')) inner = inner.slice(0, -1);
  const hasMath = inner.includes('$') || inner.includes('\\(');
  if (!hasMath && !inner.includes('[[')) return inner.split('|').map((cell) => cell.trim());
  // Hide the formulas and links while splitting, then put them back as written.
  const raw: string[] = [];
  const hide = (written: string) => {
    raw.push(written);
    return `\u0003${raw.length - 1}\u0004`;
  };
  const restore = (text: string): string => text.replace(/\u0003(\d+)\u0004/g, (_, n: string) => restore(raw[Number(n)] ?? ''));
  const masked = (
    hasMath
      ? splitInlineMath(inner)
          .map((piece) => ('math' in piece ? hide(piece.display ? `$$${piece.math}$$` : `$${piece.math}$`) : piece.text.replace(/\$/g, '\\$')))
          .join('')
      : inner
  ).replace(NOTE_LINK, (link) => hide(link));
  return masked.split('|').map((cell) => restore(cell.trim()));
}

/** A run of "|" lines (the first is line `base` of the text). A |---| line under the first one makes it the header row. */
function parseTable(lines: string[], base: number): Block {
  const hasHeader = lines.length > 1 && isTableDivider(lines[1]);
  const rows: TableRow[] = lines
    .map((line, k) => ({ line, at: base + k }))
    .filter(({ line }) => !isTableDivider(line))
    .map(({ line, at }) => tableCells(line).map((cell) => parseInline(cell, {}, at)));
  return hasHeader
    ? { type: 'table', spans: [], header: rows[0], rows: rows.slice(1) }
    : { type: 'table', spans: [], rows };
}

/**
 * The blocks of a text, with LaTeX commands JSON read as escapes put back (see math-text.ts). Its
 * marks are numbered in reading order, and a mark without a name is named after its words.
 */
export function parseRichText(text: string): Block[] {
  const blocks = parseLines(mendLatex(text).split('\n'), 0);
  numberMarks(blocks);
  numberChecks(blocks);
  return blocks;
}

/** Numbers the checklist items in reading order (inside boxes too). */
function numberChecks(blocks: Block[]): void {
  let index = 0;
  const visit = (list: Block[]) => {
    for (const block of list) {
      if (block.check) block.check.index = index++;
      visit(block.children ?? []);
    }
  };
  visit(blocks);
}

/** A text's checklist items, in reading order: ticked or not, the line each is on, and its words. */
export function textChecks(text: string): (BlockCheck & { label: string })[] {
  const out: (BlockCheck & { label: string })[] = [];
  const visit = (list: Block[]) => {
    for (const block of list) {
      if (block.check) out.push({ ...block.check, label: block.spans.map((s) => s.text).join('').trim() });
      visit(block.children ?? []);
    }
  };
  visit(parseRichText(text));
  return out;
}

/**
 * The text with the checklist item on line `line` ticked (or unticked, or set to `done`); null when
 * that line isn't a checklist item.
 */
export function toggleCheckLine(text: string, line: number, done?: boolean): string | null {
  const lines = text.split('\n');
  if (lines[line] === undefined) return null;
  const { lead } = lineIndent(lines[line]);
  const bare = lines[line].slice(lead.length);
  const found = CHECK_LINE.exec(bare);
  if (!found) return null;
  const next = done ?? found[1] === ' ';
  lines[line] = `${lead}${bare.slice(0, 2)}[${next ? 'x' : ' '}]${bare.slice(5)}`;
  return lines.join('\n');
}

/** About six words, for a mark named after the text around it. */
const MARK_LABEL_CHARS = 48;

export function shortLabel(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= MARK_LABEL_CHARS) return flat;
  const cut = flat.slice(0, MARK_LABEL_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > MARK_LABEL_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Numbers the marks in reading order, and names each "{#}" after the words after it (or else its line's). */
function numberMarks(blocks: Block[]): void {
  let index = 0;
  const perLine = new Map<number, number>();
  const visitSpans = (spans: Span[]) => {
    spans.forEach((span, i) => {
      const mark = span.mark;
      if (!mark) return;
      mark.index = index++;
      mark.nth = perLine.get(mark.line) ?? 0;
      perLine.set(mark.line, mark.nth + 1);
      if (mark.named) return;
      const after = spans.slice(i + 1).map((s) => s.text).join('');
      mark.label = shortLabel(after) || shortLabel(spans.map((s) => s.text).join('')) || 'Mark';
    });
  };
  const visit = (list: Block[]) => {
    for (const block of list) {
      visitSpans(block.spans);
      for (const row of [...(block.header ? [block.header] : []), ...(block.rows ?? [])]) for (const cell of row) visitSpans(cell);
      visit(block.children ?? []);
    }
  };
  visit(blocks);
}

/**
 * Where a ":::" fence opened at `start` closes. Fences inside it (a diagram in a box) are
 * skipped over. Without a closing line, it runs to the end.
 */
function fenceEnd(lines: string[], start: number): number {
  let depth = 0;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (isFenceClose(line)) {
      if (depth === 0) return i;
      depth--;
    } else if (FENCE_OPEN.test(line) && !imageRefOf(line)) {
      depth++;
    }
  }
  return lines.length;
}

/** Environments that number their lines; shown as one displayed equation (the reader numbers it). */
const MATH_ENVIRONMENT = /^\\begin\{(equation|align|gather|multline|alignat|flalign)(\*?)\}/;

/**
 * A displayed equation starting at line `i` ($$…$$, \[…\], ```math, or \begin{align}…), as its
 * LaTeX and the line it ends on, or null. An unclosed one is not an equation, so a stray "$$"
 * can't swallow the rest of the note.
 */
function displayMathAt(lines: string[], i: number): { math: string; end: number } | null {
  const first = lines[i].trim();
  const closedBy = (open: string, close: string) => {
    const rest = first.slice(open.length);
    // All on one line: $$ x $$ (but not "$$a$$ and $$b$$", which is text with two formulas).
    if (rest.trimEnd().endsWith(close) && rest.trim().length > close.length) {
      const math = rest.trimEnd().slice(0, -close.length);
      return math.includes(open) || math.includes(close) ? null : { math: math.trim(), end: i };
    }
    const body = [rest];
    for (let j = i + 1; j < lines.length; j++) {
      const t = lines[j].trimEnd();
      if (t.endsWith(close)) {
        body.push(t.slice(0, -close.length));
        return { math: body.join('\n').trim(), end: j };
      }
      body.push(lines[j]);
    }
    return null;
  };
  if (first.startsWith('$$')) return closedBy('$$', '$$');
  if (first.startsWith('\\[')) return closedBy('\\[', '\\]');
  if (/^```\s*(math|latex|tex|katex)\s*$/i.test(first)) {
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[j].trim().startsWith('```')) return { math: lines.slice(i + 1, j).join('\n').trim(), end: j };
    }
    return null;
  }
  const env = MATH_ENVIRONMENT.exec(first);
  if (env) {
    const begin = `\\begin{${env[1]}${env[2]}}`;
    const close = `\\end{${env[1]}${env[2]}}`;
    for (let j = i; j < lines.length; j++) {
      if (!lines[j].includes(close)) continue;
      // One block, numbered as a whole by the reader (or not at all, when starred).
      const all = lines.slice(i, j + 1).join('\n').trim();
      const body = all.slice(begin.length, all.lastIndexOf(close)).trim();
      const inner = env[1] === 'gather' ? 'gathered' : 'aligned';
      const math = env[1] === 'equation' ? body : `\\begin{${inner}}${body}\\end{${inner}}`;
      return { math: env[2] ? `${math} \\notag` : math, end: j };
    }
  }
  return null;
}

function diagramBlock(source: string, caption: string, line = -1): Block {
  return { type: 'diagram', spans: parseInline(caption.trim(), {}, line), svg: extractSvg(source) ?? '' };
}

/** The blocks of these lines, the first of which is line `base` of the text. */
function parseLines(lines: string[], base: number): Block[] {
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    // :::image <id>: an attached image, on its own line.
    const imageRef = imageRefOf(trimmed);
    if (imageRef) {
      blocks.push({ type: 'image', spans: [], imageRef });
      continue;
    }

    // :::good / :::bad / :::note boxes, :::diagram, and textbook blocks (:::definition …).
    const fence = FENCE_OPEN.exec(trimmed);
    const kind = fence ? fence[1].toLowerCase() : '';

    // :::center / :::right (and :::left inside one): its lines, placed across the page. Lines that a
    // block inside it already placed keep their place. Words after ":::center" are its first line.
    if (fence && isAlign(kind)) {
      const end = fenceEnd(lines, i);
      const inner = [...(fence[2].trim() ? [parseLine(fence[2].trim(), base + i)] : []), ...parseLines(lines.slice(i + 1, end), base + i + 1)];
      for (const block of inner) blocks.push(block.align ? block : { ...block, align: kind });
      i = end;
      continue;
    }
    if (fence && ENV_KINDS[kind]) {
      const end = fenceEnd(lines, i);
      const { difficulty, title } = splitDifficulty(fence[2].trim());
      blocks.push({
        type: 'env',
        env: ENV_KINDS[kind],
        spans: parseInline(title.trim(), {}, base + i),
        children: parseLines(lines.slice(i + 1, end), base + i + 1),
        ...(difficulty ? { difficulty } : {}),
      });
      i = end;
      continue;
    }
    if (fence && (kind === 'diagram' || kind === 'svg' || BOX_KINDS[kind])) {
      const end = fenceEnd(lines, i);
      const inside = lines.slice(i + 1, end);
      blocks.push(
        BOX_KINDS[kind]
          ? { type: 'box', box: BOX_KINDS[kind], spans: parseInline(fence[2].trim(), {}, base + i), children: parseLines(inside, base + i + 1) }
          : diagramBlock(inside.join('\n'), fence[2], base + i),
      );
      i = end;
      continue;
    }

    // ```svg … ``` fences.
    if (/^```\s*svg\b/i.test(trimmed)) {
      let end = i + 1;
      while (end < lines.length && !lines[end].trim().startsWith('```')) end++;
      blocks.push(diagramBlock(lines.slice(i + 1, end).join('\n'), ''));
      i = end;
      continue;
    }

    // Displayed equations.
    const display = displayMathAt(lines, i);
    if (display) {
      blocks.push({ type: 'math', spans: [{ text: latexToText(display.math) }], math: display.math });
      i = display.end;
      continue;
    }

    // ```lang … ``` code (an unclosed fence runs to the end of the note, as in Markdown).
    const codeFence = /^```\s*([\w+#.-]*)\s*$/.exec(trimmed);
    if (codeFence) {
      let end = i + 1;
      while (end < lines.length && !lines[end].trim().startsWith('```')) end++;
      const code = lines.slice(i + 1, end).join('\n');
      blocks.push({ type: 'code', spans: [{ text: code }], code, ...(codeFence[1] ? { lang: codeFence[1] } : {}) });
      i = end;
      continue;
    }

    // A bare <svg>…</svg>, up to the line that closes it.
    if (/^<svg[\s>]/i.test(trimmed)) {
      let end = i;
      while (end < lines.length && !/<\/svg>/i.test(lines[end])) end++;
      if (end < lines.length) {
        blocks.push(diagramBlock(lines.slice(i, end + 1).join('\n'), ''));
        i = end;
        continue;
      }
    }

    // Two or more "|" lines in a row make a table; a lone one stays a paragraph.
    if (isTableLine(lines[i])) {
      let end = i;
      while (end + 1 < lines.length && isTableLine(lines[end + 1])) end++;
      if (end > i) {
        blocks.push(parseTable(lines.slice(i, end + 1), base + i));
        i = end;
        continue;
      }
    }
    blocks.push(parseLine(lines[i], base + i));
  }
  return blocks;
}

const ALIGNS = new Set<string>(['left', 'center', 'right']);
const isAlign = (kind: string): kind is Align => ALIGNS.has(kind);

/** "---", "***" or "___" (three or more, spaces between allowed) on a line of its own. */
const RULE_LINE = /^([-*_])(?: *\1){2,}$/;

/** A lettered list item: one letter, ".", a space ("A. Causes", "b. effects"). */
const LETTER_LINE = /^([A-Za-z])\. (.*)$/;

/** The spaces and tabs in front of a line, and how many steps of indent they make (a tab is one). */
export function lineIndent(line: string): { lead: string; steps: number } {
  const lead = /^[ \t]*/.exec(line)![0];
  let width = 0;
  for (const ch of lead) width += ch === '\t' ? INDENT_STEP.length : 1;
  return { lead, steps: Math.min(INDENT_MAX, Math.floor(width / INDENT_STEP.length)) };
}

/** One line of text (line `at` of the text). */
function parseLine(written: string, at: number): Block {
  if (written.trim() === '') return { type: 'blank', spans: [] };
  const { lead, steps } = lineIndent(written);
  const block = parseBareLine(written.slice(lead.length).trimEnd() === '' ? written : written.slice(lead.length), at);
  return steps > 0 ? { ...block, indent: steps } : block;
}

/** A line without the spaces in front of it. */
function parseBareLine(line: string, at: number): Block {
  const inline = (text: string) => parseInline(text, {}, at);
  if (line.startsWith('#### ')) return { type: 'h4', spans: inline(line.slice(5)) };
  if (line.startsWith('### ')) return { type: 'h3', spans: inline(line.slice(4)) };
  if (line.startsWith('## ')) return { type: 'h2', spans: inline(line.slice(3)) };
  if (line.startsWith('# ')) return { type: 'h1', spans: inline(line.slice(2)) };
  if (RULE_LINE.test(line.trim())) return { type: 'rule', spans: [] };
  const check = CHECK_LINE.exec(line);
  if (check) return { type: 'bullet', check: { done: check[1] !== ' ', index: -1, line: at }, spans: inline(check[2] ?? '') };
  if (line.startsWith('- ') || line.startsWith('• ')) return { type: 'bullet', spans: inline(line.slice(2)) };
  const numbered = /^(\d+)\. (.*)$/.exec(line);
  if (numbered) return { type: 'number', number: Number(numbered[1]), spans: inline(numbered[2]) };
  const lettered = LETTER_LINE.exec(line);
  if (lettered) return { type: 'number', number: letterNumber(lettered[1]), letter: lettered[1], spans: inline(lettered[2]) };
  return { type: 'paragraph', spans: inline(line) };
}

/** "A" or "a" → 1, "B" → 2… */
const letterNumber = (letter: string) => letter.toUpperCase().charCodeAt(0) - 64;

/** The marker in front of a list item, without its dot: "•", "3", or the letter ("C"). */
export function listMarker(block: Pick<Block, 'type' | 'number' | 'letter'>): string {
  return block.type === 'bullet' ? '•' : (block.letter ?? String(block.number ?? 1));
}

/**
 * The marker of the item `offset` places after a lettered one: "A" → "B"; past "Z" it goes on in
 * numbers, as a list of more than 26 can't be lettered.
 */
export function nextLetter(letter: string, offset: number): string {
  const n = letterNumber(letter) + offset;
  if (n > 26) return String(n);
  const upper = String.fromCharCode(64 + n);
  return letter === letter.toLowerCase() ? upper.toLowerCase() : upper;
}

/** The text without formatting marks, for short previews. */
export function toPlainText(text: string): string {
  return blocksToPlainText(parseRichText(text));
}

/**
 * The note's text without a first heading that only repeats the title. AI apps often
 * start a note with "# <title>", and the screen already shows the title above it.
 * Only for showing and reading the note; the saved text is left as it is.
 */
export function bodyWithoutTitle(body: string, title: string): string {
  const lines = body.split('\n');
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first === -1) return body;
  const heading = /^#{1,4} (.*)$/.exec(lines[first].trim());
  if (!heading || simplify(toPlainText(heading[1])) !== simplify(title)) return body;
  const rest = lines.slice(first + 1);
  while (rest.length > 0 && rest[0].trim() === '') rest.shift();
  return rest.join('\n');
}

const simplify = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

function blocksToPlainText(blocks: Block[]): string {
  return blocks
    .map((block) => {
      const line = block.spans.map((s) => s.text).join('');
      // A diagram has nothing to read but its caption.
      if (block.type === 'diagram') return line ? `Diagram: ${line}` : '';
      if (block.type === 'image') return '';
      if (block.type === 'box' || block.type === 'env') {
        return [line, blocksToPlainText(block.children ?? [])].filter(Boolean).join('\n');
      }
      if (block.type === 'rule') return '';
      if (block.check) return `${block.check.done ? '☑' : '☐'} ${line}`;
      if (block.type === 'bullet') return `• ${line}`;
      if (block.type === 'number') return `${listMarker(block)}. ${line}`;
      if (block.type === 'table') {
        const plain = (row: TableRow) => row.map((cell) => cell.map((s) => s.text).join('')).join(' · ');
        return [...(block.header ? [block.header] : []), ...(block.rows ?? [])].map(plain).join('\n');
      }
      return line;
    })
    .join('\n');
}

// --- Editing helpers (used by the formatting toolbar) ---------------------------

export type Selection = { start: number; end: number };
export type Edit = { text: string; selection: Selection };

/**
 * Where a mark stands on its own in a line, left to right: "*" inside "**" or "***" is not an
 * italic mark, and "**" inside "****" is not a bold one.
 */
function loneMarks(line: string, mark: string): number[] {
  const sign = mark[0];
  const found: number[] = [];
  let at = 0;
  while (at < line.length) {
    if (line[at] !== sign) {
      at += 1;
      continue;
    }
    let end = at;
    while (line[end] === sign) end += 1;
    if (end - at === mark.length) found.push(at);
    at = end;
  }
  return found;
}

/**
 * Puts marks around the selected text, e.g. "**" for bold. If the selection is
 * already wrapped in those marks, they are removed instead. With nothing selected,
 * inserts a pair of marks with the cursor between them, ready to type; but with the
 * cursor at the start or end of styled words it steps over their mark instead, so
 * "**bold|**" becomes "**bold**|" and the next words are plain, and back again.
 */
export function wrapSelection(text: string, selection: Selection, mark: string): Edit {
  const { start, end } = selection;
  const before = text.slice(0, start);
  const selected = text.slice(start, end);
  const after = text.slice(end);

  if (before.endsWith(mark) && after.startsWith(mark)) {
    return {
      text: before.slice(0, -mark.length) + selected + after.slice(mark.length),
      selection: { start: start - mark.length, end: end - mark.length },
    };
  }
  if (start === end) {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const lineEnd = text.indexOf('\n', start);
    const marks = loneMarks(text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd), mark);
    // A mark only counts when it has a partner in the line, as the styling reads them.
    const paired = (at: number) => {
      const index = marks.indexOf(at - lineStart);
      return index !== -1 && (index % 2 === 1 || index + 1 < marks.length);
    };
    const step = paired(start) ? start + mark.length : paired(start - mark.length) ? start - mark.length : -1;
    if (step !== -1) return { text, selection: { start: step, end: step } };
  }
  return {
    text: before + mark + selected + mark + after,
    selection: { start: start + mark.length, end: end + mark.length },
  };
}

/** What the editor's Checklist button puts in front of a line. */
export const CHECK_PREFIX = '- [ ] ';

/** The lines a selection touches: where the first starts, where the last ends, and the lines. */
function selectedLines(text: string, selection: Selection): { lineStart: number; lineEnd: number; lines: string[] } {
  const start = Math.min(selection.start, selection.end);
  const end = Math.max(selection.start, selection.end);
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const nextBreak = text.indexOf('\n', end);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  return { lineStart, lineEnd, lines: text.slice(lineStart, lineEnd).split('\n') };
}

export type LinePrefix = '# ' | '## ' | '### ' | '#### ' | '- ' | '1. ' | 'A. ' | typeof CHECK_PREFIX;

/**
 * Turns the selected lines into headings or list items ("# " … "#### ", "- ", "1. ", "A. " for a
 * lettered list, or "- [ ] " for a checklist), keeping their indent. If every selected line already
 * has that kind of prefix, it is removed instead. Numbers and letters count up from the first line.
 */
export function toggleLinePrefix(text: string, selection: Selection, prefix: LinePrefix): Edit {
  const { lineStart, lineEnd, lines } = selectedLines(text, selection);

  const isCheck = (line: string) => /^[-•] \[[ xX]\] /.test(line);
  const hasPrefix = (line: string) =>
    prefix === '1. '
      ? /^\d+\. /.test(line)
      : prefix === 'A. '
        ? /^[A-Za-z]\. /.test(line)
        : prefix === CHECK_PREFIX
          ? isCheck(line)
          : prefix === '- '
            ? line.startsWith(prefix) && !isCheck(line)
            : line.startsWith(prefix);
  const bareOf = (line: string) => line.slice(lineIndent(line).lead.length);
  const removing = lines.every((line) => hasPrefix(bareOf(line)));

  const changed = lines
    .map((line, i) => {
      const { lead } = lineIndent(line);
      const bare = bareOf(line).replace(BLOCK_PREFIX, '');
      if (removing) return lead + bare;
      const marker = prefix === '1. ' ? `${i + 1}. ` : prefix === 'A. ' ? `${nextLetter('A', i)}. ` : prefix;
      return lead + marker + bare;
    })
    .join('\n');

  const newText = text.slice(0, lineStart) + changed + text.slice(lineEnd);
  const cursor = lineStart + changed.length;
  return { text: newText, selection: { start: cursor, end: cursor } };
}

/**
 * Indents the selected lines one step more (two spaces in front), or one step less (`by` -1). Empty
 * lines are left alone. The selection stays on the same words.
 */
export function indentLines(text: string, selection: Selection, by: 1 | -1): Edit {
  const { lineStart, lineEnd, lines } = selectedLines(text, selection);
  const start = Math.min(selection.start, selection.end);
  const end = Math.max(selection.start, selection.end);
  let firstShift = 0;
  let shift = 0;
  const changed = lines.map((line, i) => {
    let next = line;
    if (line.trim() !== '') {
      const { lead, steps } = lineIndent(line);
      if (by === 1 && steps < INDENT_MAX) next = INDENT_STEP + line;
      // One step less: the last two spaces (or a tab) in front go.
      else if (by === -1 && lead.length > 0) next = lead.endsWith('\t') ? line.slice(0, lead.length - 1) + line.slice(lead.length) : line.slice(0, Math.max(0, lead.length - INDENT_STEP.length)) + line.slice(lead.length);
    }
    const delta = next.length - line.length;
    if (i === 0) firstShift = delta;
    shift += delta;
    return next;
  });
  const joined = changed.join('\n');
  // The cursor moves with its line's words, but not back past the line's start.
  const newStart = Math.max(lineStart, start + firstShift);
  return {
    text: text.slice(0, lineStart) + joined + text.slice(lineEnd),
    selection: start === end ? { start: newStart, end: newStart } : { start: newStart, end: Math.max(newStart, end + shift) },
  };
}

/** ":::center" / ":::right" / ":::left" on a line of its own. */
const ALIGN_OPEN = /^\s*:::\s*(left|center|right)\s*$/i;

/**
 * Puts the selected lines in the middle or at the right of the page (in a ":::center" or ":::right"
 * block), or back at the left (out of one). Lines of a block that aren't selected stay as they were,
 * in a block of their own. The selection stays on the same words.
 */
export function setAlignment(text: string, selection: Selection, align: Align): Edit {
  const all = text.split('\n');
  const start = Math.min(selection.start, selection.end);
  const end = Math.max(selection.start, selection.end);
  const lineAt = (offset: number) => text.slice(0, offset).split('\n').length - 1;
  let first = lineAt(start);
  let last = lineAt(end);
  // A selection on the block's own ":::" lines means the lines between them.
  if (ALIGN_OPEN.test(all[first]) && first < last) first++;
  if (isFenceClose(all[last]) && last > first) last--;

  // The alignment block the lines are in, if any: the nearest fence above that isn't closed before them.
  let open = -1;
  for (let i = first - 1, depth = 0; i >= 0; i--) {
    const line = all[i].trim();
    if (isFenceClose(line)) depth++;
    else if (FENCE_OPEN.test(line) && !imageRefOf(line)) {
      if (depth === 0) {
        open = i;
        break;
      }
      depth--;
    }
  }
  const close = open === -1 ? -1 : fenceEnd(all, open);
  const inBlock = open !== -1 && ALIGN_OPEN.test(all[open]) && close > last && close < all.length;

  const fenced = align !== 'left';
  const selected = all.slice(first, last + 1);
  const wrapped = fenced ? [`:::${align}`, ...selected, ':::'] : selected;
  let from = first;
  let to = last;
  let replacement = wrapped;
  // How many lines of the replacement come before the first selected line.
  let lead = fenced ? 1 : 0;
  if (inBlock) {
    const keep = (part: string[]) => (part.length > 0 ? [all[open], ...part, ':::'] : []);
    const before = keep(all.slice(open + 1, first));
    replacement = [...before, ...wrapped, ...keep(all.slice(last + 1, close))];
    lead += before.length;
    from = open;
    to = close;
  } else if (!fenced) {
    return { text, selection };
  }
  const lines = [...all.slice(0, from), ...replacement, ...all.slice(to + 1)];
  // Where the first selected line now starts, to keep the selection on the same words.
  const startOf = (list: string[], line: number) => (line === 0 ? 0 : list.slice(0, line).join('\n').length + 1);
  const oldFirst = startOf(all, first);
  const newFirst = startOf(lines, from + lead);
  const shift = newFirst - oldFirst;
  return { text: lines.join('\n'), selection: { start: start + shift, end: end + shift } };
}

/** A dividing line ("---") under the cursor's line (or in place of it, if it is empty), with the cursor on a new line after it. */
export function insertDivider(text: string, selection: Selection): Edit {
  const at = Math.max(selection.start, selection.end);
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  const nextBreak = text.indexOf('\n', at);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const empty = text.slice(lineStart, lineEnd).trim() === '';
  const before = empty ? text.slice(0, lineStart) : text.slice(0, lineEnd) + '\n';
  const after = text.slice(lineEnd).replace(/^\n/, '');
  const inserted = '---\n';
  const cursor = before.length + inserted.length;
  // The cursor's new line stays empty: the text after goes on the line below it.
  const rest = after === '' || after.startsWith('\n') ? after : `\n${after}`;
  return { text: before + inserted + rest, selection: { start: cursor, end: cursor } };
}

const TABLE_TEMPLATE = '| Column 1 | Column 2 |\n|---|---|\n| | |\n| | |';

/**
 * Adds a small table (header row and two empty rows) on its own lines at the cursor,
 * with "Column 1" selected so typing replaces it.
 */
export function insertTable(text: string, selection: Selection): Edit {
  return insertOnOwnLines(text, selection, TABLE_TEMPLATE, 'Column 1');
}

/**
 * Adds a box (":::good Advantages", a bullet, ":::") on its own lines at the cursor,
 * with its title selected so typing replaces it.
 */
export function insertBox(text: string, selection: Selection, kind: BoxKind): Edit {
  const title = kind === 'good' ? 'Advantages' : kind === 'bad' ? 'Limitations' : 'Key points';
  return insertOnOwnLines(text, selection, `:::${kind} ${title}\n- \n:::`, title);
}

/**
 * A link to a note (and a section in it): made of the selected words, which it then shows
 * ("[[1990 history|the 1990s]]"), or put at the cursor ("[[1990 history]]"). Marks in the words
 * stay, just before the link. Words over more than one line stay as they are, with the link after
 * them. The cursor goes after the link.
 */
export function insertNoteLink(text: string, selection: Selection, title: string, section: string | null = null): Edit {
  const start = Math.min(selection.start, selection.end);
  const end = Math.max(selection.start, selection.end);
  const picked = text.slice(start, end);
  if (picked.trim() !== '' && !picked.includes('\n')) {
    const lead = /^\s*/.exec(picked)![0];
    const trail = /\s*$/.exec(picked)![0];
    const marks = picked.match(MARK_TOKEN) ?? [];
    const words = oneLine(toPlainText(withoutMarks(picked)));
    const link = marks.join('') + noteLinkToken(title, { section, words });
    const cursor = start + lead.length + link.length;
    return { text: text.slice(0, start) + lead + link + trail + text.slice(end), selection: { start: cursor, end: cursor } };
  }
  // At the cursor (or after the words), with a space between it and the words around it.
  const space = end > 0 && !/\s/.test(text[end - 1]) ? ' ' : '';
  const after = end < text.length && /[\p{L}\p{N}]/u.test(text[end]) ? ' ' : '';
  const link = noteLinkToken(title, { section });
  const cursor = end + space.length + link.length;
  return { text: text.slice(0, end) + space + link + after + text.slice(end), selection: { start: cursor, end: cursor } };
}

/** Puts `template` on its own lines at the cursor (blank line before and after) and selects `select` in it. */
function insertOnOwnLines(text: string, selection: Selection, template: string, select: string): Edit {
  const at = selection.end;
  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before === '' ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const rest = after.replace(/^\n{1,2}/, '');
  const tail = rest ? '\n\n' : '';
  const start = before.length + lead.length + template.indexOf(select);
  return {
    text: before + lead + template + tail + rest,
    selection: { start, end: start + select.length },
  };
}

export type ColumnSize = {
  /** Characters in the column's longest cell, capped so one long cell can't take the whole table. */
  text: number;
  /** Characters in its longest single word: the narrowest the column can be without breaking words. */
  word: number;
};

const MAX_COLUMN_CHARS = 40;

/** How much room each column of a table needs, from what is written in it. */
export function tableColumnSizes(block: Pick<Block, 'header' | 'rows'>): ColumnSize[] {
  const rows = [...(block.header ? [block.header] : []), ...(block.rows ?? [])];
  const columns = Math.max(0, ...rows.map((row) => row.length));
  return Array.from({ length: columns }, (_, c) => {
    let text = 1;
    let word = 1;
    for (const row of rows) {
      const cell = (row[c] ?? []).map((s) => s.text).join('').trim();
      text = Math.max(text, Math.min(cell.length, MAX_COLUMN_CHARS));
      for (const w of cell.split(/\s+/)) word = Math.max(word, Math.min(w.length, MAX_COLUMN_CHARS));
    }
    return { text, word };
  });
}
