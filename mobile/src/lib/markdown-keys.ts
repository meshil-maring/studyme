// What the cursor, Enter and Backspace do in the web's note editor, where a note is shown formatted
// with its marks hidden (markdown-plan.ts): the cursor steps over hidden marks, Enter goes on with a
// list, and a backspace at the start of a list item takes its bullet off. As Android's formatted box
// does (modules/ink-canvas, editor/RichEditText.kt).

import type { PlanLine } from '@/lib/markdown-plan';
import { nextLetter } from '@/lib/rich-text';

/** Characters replaced in the text, counted in the text as it was before any of an edit's changes. */
export type TextChange = { from: number; to: number; insert: string };
/** Changes in the text's order, and where the cursor is after them (in the new text). */
export type KeyEdit = { changes: TextChange[]; cursor: number };

const cut = (from: number, to: number): TextChange => ({ from, to, insert: '' });
const stay = (cursor: number): KeyEdit => ({ changes: [], cursor });

/** The number of the line `offset` is on (a line takes in the place after its last character). */
export function planIndex(lines: readonly PlanLine[], offset: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid].start <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** A line the cursor doesn't go on: block syntax, a dividing line, a label. */
export const isHiddenLine = (line: PlanLine) =>
  line.kind === 'fence' || line.kind === 'rule' || line.kind === 'label' || line.kind === 'divider';

/** How many characters at the line's start are hidden: its indent and marker, a mark, or a row's first "|". */
export function hiddenLead(line: PlanLine): number {
  if (line.row) return line.row.pipes[0] + 1;
  if (line.prefix > 0) return line.prefix;
  const first = line.runs[0];
  return first && first.start === 0 && (first.hide || first.flag) ? first.end : 0;
}

/** The nearest place the cursor can be on a line before (`back`) or after line `k`. */
function visibleNear(lines: readonly PlanLine[], k: number, back: boolean): number | null {
  const before = () => {
    const line = lines.slice(0, k).findLast((l) => !isHiddenLine(l));
    return line ? line.start + line.length : null;
  };
  const after = () => {
    const line = lines.slice(k + 1).find((l) => !isHiddenLine(l));
    return line ? line.start + hiddenLead(line) : null;
  };
  return back ? (before() ?? after()) : (after() ?? before());
}

/**
 * How the cursor came to where it is: a step back or on (an arrow key), a line up or down, or a
 * jump (a click), which goes to the nearer side of what is hidden.
 */
export type CursorMove = 'back' | 'on' | 'up' | 'down' | 'jump';

/** Where the cursor goes instead of `pos`, if `pos` is inside something hidden. */
export function snapCursor(lines: readonly PlanLine[], pos: number, move: CursorMove = 'jump'): number {
  if (lines.length === 0) return pos;
  const k = planIndex(lines, pos);
  const line = lines[k];
  if (isHiddenLine(line)) return visibleNear(lines, k, move === 'back' || move === 'up') ?? pos;
  const lead = hiddenLead(line);
  if (pos < line.start + lead) {
    if (move === 'back' && k > 0) return visibleNear(lines, k, true) ?? line.start + lead;
    return line.start + lead;
  }
  // After a row's last "|" there is no cell to write in.
  const lastPipe = line.row && line.row.cells.at(-1)?.[1];
  if (lastPipe !== undefined && pos > line.start + lastPipe) {
    const next = move === 'on' && k + 1 < lines.length ? visibleNear(lines, k, false) : null;
    return next !== null && next > pos ? next : line.start + lastPipe;
  }
  for (const run of line.runs) {
    if (!run.hide && !run.flag) continue;
    const a = line.start + run.start;
    const b = line.start + run.end;
    if (pos <= a || pos >= b) continue;
    if (move === 'back') return a;
    if (move === 'on') return b;
    return pos - a < b - pos ? a : b;
  }
  return pos;
}

/** Where the character seen before `pos` ends, past hidden marks; the line's start if there is none. */
function pastHidden(line: PlanLine, pos: number): number {
  let at = pos;
  for (let k = line.runs.length - 1; k >= 0; k--) {
    const run = line.runs[k];
    if (run.hide && run.end > run.start && line.start + run.end === at) at = line.start + run.start;
  }
  return at;
}

const EMPTY_PAIRS = ['****', '____', '====', '~~~~'];

/** Takes out `from`–`to`, and with them the pair of marks that would be left with nothing between them. */
function cutWithPair(text: string, from: number, to: number): KeyEdit {
  const around = text.slice(Math.max(0, from - 2), from) + text.slice(to, to + 2);
  const by = EMPTY_PAIRS.includes(around) ? 2 : 0;
  return { changes: [cut(from - by, to + by)], cursor: from - by };
}

/** A whole line, with its "\n" (the text's last line: the one before it). */
function cutLine(text: string, line: PlanLine): TextChange {
  const end = line.start + line.length;
  return end < text.length ? cut(line.start, end + 1) : cut(Math.max(0, line.start - 1), end);
}

/** The ":::" line closing the block opened on line `open`, if there is one. */
function closingOf(text: string, lines: readonly PlanLine[], open: number): PlanLine | null {
  let depth = 0;
  for (const line of lines.slice(open + 1)) {
    const t = text.slice(line.start, line.start + line.length).trim();
    if (t === ':::') {
      if (depth === 0) return line;
      depth--;
    } else if (/^:::[a-z]/i.test(t) && !/^:::image/i.test(t)) {
      depth++;
    }
  }
  return null;
}

/**
 * A backspace at `pos` where something hidden is in the way, done as the student would expect from
 * what they see. Null: an ordinary backspace.
 */
export function backspaceEdit(text: string, lines: readonly PlanLine[], pos: number): KeyEdit | null {
  if (pos <= 0 || lines.length === 0) return null;
  const k = planIndex(lines, pos);
  const line = lines[k];
  const { start } = line;
  const lead = hiddenLead(line);

  // At the start of a list item or heading: its marker goes (the indent stays); then the indent.
  if (lead > 0 && pos === start + lead) {
    const indent = /^[ \t]*/.exec(text.slice(start, pos))![0];
    const words = start + indent.length;
    if (line.kind === 'heading' || line.kind === 'bullet' || line.kind === 'number' || line.kind === 'check') {
      return { changes: [cut(words, pos)], cursor: words };
    }
    if (line.kind === 'text' && line.indent > 0 && line.prefix > 0) {
      const from = indent.endsWith('\t') ? words - 1 : Math.max(start, words - 2);
      return { changes: [cut(from, words)], cursor: from };
    }
  }

  const end = pastHidden(line, pos);
  if (end <= start) {
    const above = atLineStart(text, lines, k, pos);
    if (above) return above;
    if (pos === start) return null;
    // Only marks between the line's start and the cursor. A box's title, an equation or a table row
    // isn't joined to the line above (that would undo the block): the cursor goes up.
    if (line.kind === 'title' || line.kind === 'math' || line.kind === 'row') return stay(visibleNear(lines, k, true) ?? pos);
    return { changes: [cut(start - 1, start)], cursor: pos - 1 };
  }

  // In a table, a "|" is the line between two cells: the cursor goes to the cell before, or up from
  // the first one. An empty cell keeps the space that holds it open.
  const cell = line.row?.cells.findLast(([from]) => start + from <= end);
  if (cell && (end === start + cell[0] || !text.slice(start + cell[0], start + cell[1]).trim())) {
    return stay(cell === line.row!.cells[0] ? (visibleNear(lines, k, true) ?? pos) : start + cell[0] - 1);
  }

  // A place mark's flag goes in one.
  const flag = line.runs.find((run) => run.flag && start + run.end === end);
  if (flag) return { changes: [cut(start + flag.start, end)], cursor: start + flag.start };

  // The character seen before the cursor: an emoji's two halves go together.
  const from = /[\uDC00-\uDFFF]/.test(text[end - 1]) && /[\uD800-\uDBFF]/.test(text[end - 2] ?? '') ? end - 2 : end - 1;
  // The last character between a pair of marks: the pair goes with it.
  const opens = line.runs.find((run) => run.hide && start + run.end === from);
  const closes = opens && line.runs.find((run) => run.hide && start + run.start === end && run.end - run.start === opens.end - opens.start);
  if (opens && closes && opens.start >= line.prefix) return cutWithPair(text, start + opens.start, start + closes.end);
  if (end !== pos) return { changes: [cut(from, end)], cursor: pos - (end - from) };
  return null;
}

/**
 * A backspace at the start of line `k` when the line above is hidden: a dividing line or a picture
 * goes; the start of an alignment block, a box without a title or code takes the block off its
 * lines; otherwise the cursor goes up to the line above that shows, and nothing is deleted. Null
 * when the line above is an ordinary one.
 */
function atLineStart(text: string, lines: readonly PlanLine[], k: number, pos: number): KeyEdit | null {
  if (k === 0) return stay(pos);
  const above = lines[k - 1];
  if (!isHiddenLine(above) && above.kind !== 'title') return null;
  const written = text.slice(above.start, above.start + above.length).trim();
  const off = (close: PlanLine | null | undefined): KeyEdit => ({
    changes: close ? [cutLine(text, above), cutLine(text, close)] : [cutLine(text, above)],
    cursor: pos - above.length - 1,
  });
  if (above.kind === 'rule' || (above.kind === 'label' && above.label === 'Picture')) return off(null);
  if (above.kind === 'label' && above.label?.startsWith('Code')) {
    // The code's closing "```" goes with its opening one.
    const close = lines.slice(k).find((l) => l.kind !== 'code');
    return off(close?.kind === 'fence' && text.slice(close.start, close.start + close.length).trim().startsWith('```') ? close : null);
  }
  if (above.kind === 'fence' && /^:::./.test(written)) return off(closingOf(text, lines, k - 1));
  return stay(visibleNear(lines, k, true) ?? pos);
}

/**
 * A change typed next to a table that is drawn over its room in the text (`tables`: where the lines
 * of each start and end), so that the table stays on lines of its own: a phone's keyboard can
 * delete a whole word, or the "\n" next to the table. Taking all of a table out is fine; part of
 * one, which isn't seen as text, stays as it is.
 */
export function besideTables(text: string, tables: readonly { from: number; to: number }[], change: TextChange): TextChange {
  const { from, to } = change;
  let { insert } = change;
  for (const table of tables) {
    if (from <= table.from && to >= table.to) continue;
    if (to > table.from && from < table.to) return { from, to: from, insert: '' };
    if (to === table.from) {
      const before = insert.at(-1) ?? text[from - 1];
      if (before !== undefined && before !== '\n') insert += '\n';
    } else if (from === table.to) {
      const after = insert[0] ?? text[to];
      if (after !== undefined && after !== '\n') insert = `\n${insert}`;
    }
  }
  return insert === change.insert ? change : { from, to, insert };
}

/** "  - ", "- [ ] ", "3. ", "C. " in front of a line: its indent, marker, number or letter, and words. */
const LIST = /^([ \t]*)([-•] \[[ xX]\] |[-•] |(\d+)\. |([A-Za-z])\. )(.*)$/;

/**
 * Enter with `from`–`to` selected: a list goes on (the next number or letter, an empty checkbox), an
 * empty item ends the list, an indented line keeps its indent, and a table gets a new row.
 */
export function enterEdit(text: string, from: number, to: number): KeyEdit {
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  // A table's row isn't split: its new row goes below it, and below the |---| line under a header.
  const row = from === to && /^[ \t]*\|.*\|[ \t]*(?=\n|$)(\n[ \t]*\|[ \t]*:?-[|:\- \t]*(?=\n|$))?/.exec(text.slice(lineStart));
  if (row && row[0].length > to - lineStart) return enterEdit(text, lineStart + row[0].length, lineStart + row[0].length);
  const line = text.slice(lineStart, from);
  const rest = /^[^\n]*/.exec(text.slice(to))![0];
  const next = (words: string, cursor = words.length): KeyEdit => ({
    changes: [{ from, to, insert: `\n${words}` }],
    cursor: from + 1 + cursor,
  });
  /** The item or row is empty: it goes, and the cursor stays on its line. */
  const end = (): KeyEdit => ({ changes: [cut(lineStart, to)], cursor: lineStart });

  const item = LIST.exec(line);
  if (item) {
    const [, lead, marker, number, letter, words] = item;
    if (!words.trim() && !rest.trim()) return end();
    if (number) return next(`${lead}${Number(number) + 1}. `);
    if (letter) return next(`${lead}${nextLetter(letter, 1)}. `);
    return next(lead + (marker.includes('[') ? `${marker[0]} [ ] ` : marker));
  }
  const trimmed = line.trim();
  if (trimmed.startsWith('|') && trimmed.length > 1 && !rest) {
    const cells = trimmed.replace(/^\|+|\|+$/g, '').split('|');
    if (cells.every((cell) => !cell.trim())) return end();
    return next(`|${' |'.repeat(cells.length)}`, 2);
  }
  const indent = /^[ \t]*/.exec(line)![0];
  return next(indent && trimmed && !/^(#|:::)/.test(trimmed) ? indent : '');
}

/** Ticks a checklist item, or takes its tick off; null when the line isn't one. */
export function tickEdit(text: string, line: PlanLine): TextChange | null {
  if (line.kind !== 'check') return null;
  const box = text.indexOf('[', line.start);
  if (box < 0 || box + 1 >= line.start + line.prefix) return null;
  return { from: box + 1, to: box + 2, insert: line.done ? ' ' : 'x' };
}
