// The web's formatted text box, without React (rich-editor.web.tsx puts it on the screen): a
// CodeMirror view whose text is the note's Markdown. markdown-plan.ts says how each line looks;
// here that becomes hidden marks, bullets, checkboxes, boxes and tables. Colours and sizes are CSS
// variables ("--re-…") set on the box around it, so the theme can change without a new view.

import { Annotation, EditorSelection, EditorState, Facet, findClusterBreak, Prec, StateEffect, StateField, type Range, type SelectionRange, type TransactionSpec } from '@codemirror/state';
import { Decoration, EditorView, keymap, placeholder, WidgetType, type Command, type DecorationSet } from '@codemirror/view';

import type { EditorShortcut } from '@/lib/editor-commands';
import { backspaceEdit, besideTables, enterEdit, planIndex, snapCursor, tickEdit, type CursorMove, type KeyEdit, type TextChange } from '@/lib/markdown-keys';
import { isOfTable, planCell, planMarkdown, withTablesHidden, type PlanLine, type RunStyle } from '@/lib/markdown-plan';
import type { Align, Selection } from '@/lib/rich-text';

/** Past this many characters the text is shown as written, so typing stays quick (as on Android). */
export const MAX_FORMATTED = 60000;

// --- How the text is drawn ----------------------------------------------------------------------

const element = (tag: string, className: string, text = '') => {
  const el = document.createElement(tag);
  el.className = className;
  if (text) el.textContent = text;
  return el;
};

/** A bullet or number in front of a line, a block's name in place of its marks, a place mark's flag. */
class WordsWidget extends WidgetType {
  constructor(
    readonly className: string,
    readonly text: string,
  ) {
    super();
  }
  eq(other: WordsWidget) {
    return other.className === this.className && other.text === this.text;
  }
  toDOM() {
    return element('span', this.className, this.text);
  }
}

class CheckWidget extends WidgetType {
  constructor(readonly done: boolean) {
    super();
  }
  eq(other: CheckWidget) {
    return other.done === this.done;
  }
  toDOM(view: EditorView) {
    const slot = element('span', 're-marker');
    const box = element('span', this.done ? 're-check re-checked' : 're-check', this.done ? '✓' : '');
    box.setAttribute('role', 'checkbox');
    box.setAttribute('aria-checked', String(this.done));
    box.setAttribute('aria-label', 'Done');
    // The cursor stays where it was.
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('click', () => {
      const lines = view.state.field(formatting).lines;
      const line = lines[planIndex(lines, view.posAtDOM(slot))];
      const change = line && tickEdit(view.state.doc.toString(), line);
      if (change) view.dispatch({ changes: change, userEvent: 'input' });
    });
    slot.append(box);
    return slot;
  }
  ignoreEvent() {
    return true;
  }
}

/** The room kept where a table is: the table editor (components/notes/table) is drawn over it. */
class GapWidget extends WidgetType {
  constructor(
    readonly height: number,
    readonly box: string,
  ) {
    super();
  }
  eq(other: GapWidget) {
    return other.height === this.height && other.box === this.box;
  }
  toDOM() {
    const gap = element('div', this.box ? `re-gap re-box re-${this.box}` : 're-gap');
    gap.style.height = `${this.height}px`;
    return gap;
  }
  updateDOM(dom: HTMLElement, _view: EditorView, from: GapWidget) {
    if (from.box !== this.box) return false;
    dom.style.height = `${this.height}px`;
    return true;
  }
  get estimatedHeight() {
    return this.height;
  }
  // A click beside the table puts the cursor on the nearest line.
  ignoreEvent() {
    return false;
  }
}

const HIDDEN = Decoration.replace({});

const RUN_CLASSES: [keyof RunStyle, string][] = [
  ['bold', 're-bold'],
  ['italic', 're-italic'],
  ['highlight', 're-highlight'],
  ['code', 're-code'],
  ['link', 're-link'],
  ['faded', 're-faded'],
  ['serif', 're-serif'],
];

function runClass(style: RunStyle): string {
  const names = RUN_CLASSES.filter(([key]) => style[key]).map(([, name]) => name);
  const under = style.underline || style.link;
  if (under && style.strike) names.push('re-under-strike');
  else if (under) names.push('re-under');
  else if (style.strike) names.push('re-strike');
  return names.join(' ');
}

const INDENT_EM = 1.1;
/** How much room a list's marker has in front of its words (em). */
function markerWidth(line: PlanLine): number {
  if (line.kind === 'check') return 1.5;
  if (line.kind === 'bullet') return 1.25;
  if (line.kind === 'number') return Math.max(1.3, (line.marker?.length ?? 0) * 0.55 + 0.5);
  return 0;
}

/** How wide some words are drawn (px), to line up a table's columns. */
export type Measure = (words: string, style: RunStyle) => number;

function lineLook(line: PlanLine): Decoration {
  const classes = ['re-line', `re-kind-${line.kind}`];
  if (line.kind === 'heading') classes.push(`re-h${line.level}`);
  if (line.align !== 'left') classes.push(`re-${line.align}`);
  if (line.box) classes.push('re-box', `re-${line.box}`);
  if (line.boxTop) classes.push('re-top');
  if (line.boxBottom) classes.push('re-bottom');
  if (line.row?.first) classes.push('re-first');
  const lead = line.indent * INDENT_EM + markerWidth(line);
  const style = lead > 0 ? `--re-lead: ${lead.toFixed(2)}em; --re-marker: ${markerWidth(line).toFixed(2)}em` : '';
  return Decoration.line({ attributes: { class: classes.join(' '), ...(style ? { style } : {}) } });
}

/** How wide each table's columns are (px): their widest cell. */
function columnWidths(text: string, lines: PlanLine[], measure: Measure): Map<number, { row: number[][]; columns: number[] }> {
  const tables = new Map<number, { row: number[][]; columns: number[] }>();
  for (const line of lines) {
    const row = line.row;
    if (!row) continue;
    const table = tables.get(row.table) ?? { row: [], columns: [] };
    tables.set(row.table, table);
    row.cells.forEach(([from, to], c) => {
      let width = 0;
      let at = from;
      const add = (end: number, style: RunStyle) => {
        if (end > at) width += measure(text.slice(line.start + at, line.start + end), style);
        at = Math.max(at, end);
      };
      for (const run of line.runs) {
        if (run.start < from || run.end > to) continue;
        add(run.start, {});
        if (run.hide || run.flag) at = run.end;
        else add(run.end, run.style ?? {});
      }
      add(to, {});
      table.columns[c] = Math.max(table.columns[c] ?? 0, Math.ceil(width));
    });
  }
  return tables;
}

/** What the box is for, apart from a note's text. */
export type Shown = {
  /** A table's cell: its words have no blocks, sit at a side, and are bold in the header. */
  cell: { align: Align; bold: boolean } | null;
  /** The note's tables are drawn over the box, which keeps this much room for each (px). Null: it draws them itself. */
  gaps: readonly number[] | null;
};
/** Room for a table that hasn't said how tall it is. */
const GAP = 120;

const showAs = StateEffect.define<Shown>();
const shown = StateField.define<Shown>({
  create: () => ({ cell: null, gaps: null }),
  update: (now, tr) => tr.effects.find((e) => e.is(showAs))?.value ?? now,
});

/** Each line of the text, as this box shows it. */
function planText(text: string, { cell, gaps }: Shown): PlanLine[] {
  if (cell) return planCell(text, cell.align, cell.bold);
  return gaps ? withTablesHidden(planMarkdown(text)) : planMarkdown(text);
}

/** `gapsAt`: where the lines of each table kept room for start and end. */
type Formatting = { lines: PlanLine[]; marks: DecorationSet; cells: DecorationSet; gapsAt: { from: number; to: number }[] };
const PLAIN: Formatting = { lines: [], marks: Decoration.none, cells: Decoration.none, gapsAt: [] };

function format(text: string, measure: Measure, as: Shown): Formatting {
  if (text.length > MAX_FORMATTED) return PLAIN;
  const lines = planText(text, as);
  const marks: Range<Decoration>[] = [];
  const cells: Range<Decoration>[] = [];
  const gapsAt: Formatting['gapsAt'] = [];
  const tables = columnWidths(text, lines, measure);

  lines.forEach((line, k) => {
    // A diagram's source is part of the label on its first line.
    if (line.inside) return;
    if (as.gaps && isOfTable(line)) {
      // All of a table's lines are one gap, at the first.
      if (k > 0 && isOfTable(lines[k - 1])) return;
      let last = k;
      while (lines[last + 1] && isOfTable(lines[last + 1])) last++;
      const widget = new GapWidget(as.gaps[gapsAt.length] ?? GAP, line.box ?? '');
      const to = lines[last].start + lines[last].length;
      marks.push(Decoration.replace({ widget, block: true }).range(line.start, to));
      gapsAt.push({ from: line.start, to });
      return;
    }
    const { start } = line;
    const end = start + line.length;
    marks.push(lineLook(line).range(start));
    if (line.kind === 'label') {
      let last = k;
      while (lines[last + 1]?.inside) last++;
      const to = lines[last].start + lines[last].length;
      if (to > start) marks.push(Decoration.replace({ widget: new WordsWidget('re-chip', line.label ?? '') }).range(start, to));
      return;
    }
    line.runs.forEach((run, r) => {
      if (run.start >= run.end) return;
      const from = start + run.start;
      const to = start + run.end;
      if (run.flag) {
        marks.push(Decoration.replace({ widget: new WordsWidget('re-flag', '⚑') }).range(from, to));
      } else if (!run.hide) {
        marks.push(Decoration.mark({ class: runClass(run.style ?? {}) }).range(from, to));
      } else if (r === 0 && line.kind === 'check') {
        marks.push(Decoration.replace({ widget: new CheckWidget(line.done === true) }).range(from, to));
      } else if (r === 0 && line.marker) {
        marks.push(Decoration.replace({ widget: new WordsWidget('re-marker', line.marker) }).range(from, to));
      } else if (r === 0 && line.kind === 'title' && line.label) {
        marks.push(Decoration.replace({ widget: new WordsWidget('re-chip', line.label) }).range(from, to));
      } else {
        marks.push(HIDDEN.range(from, to));
      }
    });
    if (line.row) {
      const columns = tables.get(line.row.table)?.columns ?? [];
      for (const pipe of line.row.pipes) marks.push(HIDDEN.range(start + pipe, start + pipe + 1));
      if (line.row.pipes.length > 0) {
        const after = line.row.cells.at(-1)?.[1] ?? 0;
        // Spaces after the last "|" aren't a cell.
        if (start + after + 1 < end) marks.push(HIDDEN.range(start + after + 1, end));
      }
      line.row.cells.forEach(([from, to], c) => {
        const attributes = { class: line.row!.header ? 're-cell re-head' : 're-cell', style: `--re-column: calc(${columns[c]}px + 1em)` };
        if (to > from) cells.push(Decoration.mark({ attributes, inclusive: true }).range(start + from, start + to));
      });
    }
  });
  return { lines, marks: Decoration.set(marks, true), cells: Decoration.set(cells, true), gapsAt };
}

/** The font or its size changed: the tables' columns are measured again. */
const measureAgain = StateEffect.define<null>();

/** The view's measure of words, in its font. */
const measuring = Facet.define<Measure, Measure>({ combine: (given) => given[0] ?? ((words) => words.length * 9) });

/** How the text is shown now. */
const formatting = StateField.define<Formatting>({
  create: (state) => format(state.doc.toString(), state.facet(measuring), state.field(shown)),
  update: (now, tr) =>
    tr.docChanged || tr.effects.some((e) => e.is(measureAgain) || e.is(showAs))
      ? format(tr.newDoc.toString(), tr.startState.facet(measuring), tr.effects.find((e) => e.is(showAs))?.value ?? tr.startState.field(shown))
      : now,
  provide: (field) => [
    // The cells go round the words' own styles, so they come later.
    Prec.high(EditorView.decorations.from(field, (f) => f.marks)),
    Prec.low(EditorView.decorations.from(field, (f) => f.cells)),
  ],
});

// --- The cursor ---------------------------------------------------------------------------------

/** How the cursor moved, for stepping over what is hidden. */
const cursorMove = Annotation.define<CursorMove>();
/** The whole text is selected, its first line's marks too: deleting it then leaves nothing behind. */
const wholeText = Annotation.define<boolean>();
/** A change made by the app (a command, undo, a note opening), not by typing. */
const fromApp = Annotation.define<boolean>();

/** Keeps the cursor out of what is hidden, however it moved. */
const steppingOverMarks = EditorState.transactionFilter.of((tr) => {
  // Moving the cursor would break off a word being composed (Japanese, an Android keyboard…).
  if ((!tr.selection && !tr.docChanged) || tr.isUserEvent('input.type.compose') || tr.annotation(wholeText)) return tr;
  const text = tr.newDoc.toString();
  if (text.length > MAX_FORMATTED) return tr;
  const lines = tr.docChanged ? planText(text, tr.startState.field(shown)) : tr.startState.field(formatting).lines;
  const now = tr.newSelection.main;
  const before = tr.startState.selection.main;
  const step = (to: number, from: number): CursorMove => {
    if (tr.docChanged) return 'jump';
    return tr.annotation(cursorMove) ?? (from - to === 1 ? 'back' : to - from === 1 ? 'on' : 'jump');
  };
  const head = snapCursor(lines, now.head, step(now.head, before.head));
  const anchor = now.empty ? head : snapCursor(lines, now.anchor, step(now.anchor, before.anchor));
  if (head === now.head && anchor === now.anchor) return tr;
  return [tr, { selection: EditorSelection.single(anchor, head), sequential: true }];
});

/** The cursor is about to go into the room kept for a table (its number), from the line above or below it. */
type EnterGap = (table: number, from: 'above' | 'below') => void;
const enteringGap = Facet.define<EnterGap, EnterGap | null>({ combine: (given) => given[0] ?? null });

/** Goes into the table between the cursor and `to`, the one nearest the cursor; false when there is none. */
function enterGap(view: EditorView, to: number): boolean {
  const enter = view.state.facet(enteringGap);
  const { head } = view.state.selection.main;
  const { gapsAt } = view.state.field(formatting);
  const down = to > head;
  const table = down ? gapsAt.findIndex((gap) => gap.from > head && gap.from <= to) : gapsAt.findLastIndex((gap) => gap.to < head && gap.to >= to);
  if (!enter || table < 0) return false;
  enter(table, down ? 'above' : 'below');
  return true;
}

/** What is typed or deleted next to a table leaves it whole. */
const keepingTables = EditorState.transactionFilter.of((tr) => {
  const { gapsAt } = tr.startState.field(formatting);
  if (!tr.docChanged || gapsAt.length === 0 || tr.annotation(fromApp)) return tr;
  const text = tr.startState.doc.toString();
  const changes: TextChange[] = [];
  let same = true;
  tr.changes.iterChanges((from, to, _fromNew, _toNew, insert) => {
    const typed = { from, to, insert: insert.toString() };
    const kept = besideTables(text, gapsAt, typed);
    if (kept !== typed) same = false;
    changes.push(kept);
  });
  return same ? tr : { changes, userEvent: 'input' };
});

/** Moves the cursor, or with `extend` the end of the selection. */
function moving(by: (view: EditorView, range: SelectionRange) => SelectionRange, move: CursorMove, extend: boolean): Command {
  return (view) => {
    const range = view.state.selection.main;
    // An arrow key with words selected goes to the selection's side.
    const collapses = !extend && !range.empty && (move === 'back' || move === 'on');
    const to = collapses ? EditorSelection.cursor(move === 'back' ? range.from : range.to) : by(view, range);
    if (range.empty && !extend && move !== 'jump' && enterGap(view, to.head)) return true;
    const selection = extend ? EditorSelection.range(range.anchor, to.head, to.goalColumn) : EditorSelection.cursor(to.head, to.assoc, undefined, to.goalColumn);
    view.dispatch({ selection: EditorSelection.create([selection]), annotations: cursorMove.of(collapses ? 'jump' : move), scrollIntoView: true, userEvent: 'select' });
    return true;
  };
}

const char = (forward: boolean) => (view: EditorView, range: SelectionRange) => view.moveByChar(range, forward);
const word = (forward: boolean) => (view: EditorView, range: SelectionRange) => view.moveByGroup(range, forward);
const vertical = (forward: boolean) => (view: EditorView, range: SelectionRange) => view.moveVertically(range, forward);
const side = (forward: boolean) => (view: EditorView, range: SelectionRange) => view.moveToLineBoundary(range, forward);
const noteEnd = (forward: boolean) => (view: EditorView) => EditorSelection.cursor(forward ? view.state.doc.length : 0);

const motion = (key: string, by: Parameters<typeof moving>[0], move: CursorMove, mac?: string) => ({
  key,
  ...(mac ? { mac } : {}),
  run: moving(by, move, false),
  shift: moving(by, move, true),
  preventDefault: true,
});

// --- Typing -------------------------------------------------------------------------------------

function apply(view: EditorView, edit: KeyEdit, userEvent: string): boolean {
  const spec: TransactionSpec = { changes: edit.changes, selection: { anchor: edit.cursor }, scrollIntoView: true, userEvent };
  view.dispatch(spec);
  return true;
}

const enter: Command = (view) => {
  const { from, to } = view.state.selection.main;
  // In a table's cell, only a new line.
  if (view.state.field(shown).cell) return apply(view, { changes: [{ from, to, insert: '\n' }], cursor: from + 1 }, 'input');
  return apply(view, enterEdit(view.state.doc.toString(), from, to), 'input');
};

const removeSelected = (view: EditorView): boolean => {
  const { from, to, empty } = view.state.selection.main;
  if (empty) return false;
  return apply(view, { changes: [{ from, to, insert: '' }], cursor: from }, 'delete.selection');
};

const backspace: Command = (view) => {
  if (removeSelected(view)) return true;
  const { state } = view;
  const pos = state.selection.main.head;
  if (pos === 0 || (pos === state.doc.lineAt(pos).from && enterGap(view, pos - 1))) return true;
  const edit = backspaceEdit(state.doc.toString(), state.field(formatting).lines, pos);
  if (edit) return apply(view, edit, 'delete.backward');
  const line = state.doc.lineAt(pos);
  const from = pos === line.from ? pos - 1 : line.from + findClusterBreak(line.text, pos - line.from, false);
  return apply(view, { changes: [{ from, to: pos, insert: '' }], cursor: from }, 'delete.backward');
};

/** Delete: the character seen after the cursor goes, as a backspace after it would do. */
const deleteForward: Command = (view) => {
  if (removeSelected(view)) return true;
  const { state } = view;
  const lines = state.field(formatting).lines;
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  let at = pos;
  // Past hidden marks, to the next character that shows.
  const plan = lines[planIndex(lines, pos)];
  for (const run of plan?.runs ?? []) if (run.hide && plan.start + run.start === at) at = plan.start + run.end;
  if (at < line.to) {
    const to = line.from + findClusterBreak(line.text, at - line.from, true);
    const edit = backspaceEdit(state.doc.toString(), lines, to) ?? { changes: [{ from: at, to, insert: '' }], cursor: pos };
    return apply(view, edit, 'delete.forward');
  }
  if (line.to === state.doc.length || enterGap(view, line.to + 1)) return true;
  // At a line's end: the next line joins it, without its list marker. A block's lines stay as they are.
  const next = lines[planIndex(lines, line.to + 1)];
  if (next && !['text', 'heading', 'bullet', 'number', 'check'].includes(next.kind)) return true;
  return apply(view, { changes: [{ from: line.to, to: line.to + 1 + (next?.prefix ?? 0), insert: '' }], cursor: pos }, 'delete.forward');
};

const deleteWord =
  (forward: boolean): Command =>
  (view) => {
    if (removeSelected(view)) return true;
    const range = view.state.selection.main;
    const line = view.state.doc.lineAt(range.head);
    const to = view.moveByGroup(range, forward).head;
    // Only within the line; at its side, as one character.
    const end = forward ? Math.min(to, line.to) : Math.max(to, line.from + (view.state.field(formatting).lines[line.number - 1]?.prefix ?? 0));
    if (forward ? end <= range.head : end >= range.head) return (forward ? deleteForward : backspace)(view);
    const from = Math.min(end, range.head);
    return apply(view, { changes: [{ from, to: Math.max(end, range.head), insert: '' }], cursor: from }, 'delete.group');
  };

const selectAll: Command = (view) => {
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length }, annotations: wholeText.of(true), userEvent: 'select' });
  return true;
};

// --- The box ------------------------------------------------------------------------------------

/** The room inside a coloured box, at the left of its words (em). */
const BOX_INSET = 0.9;

const theme = EditorView.theme({
  '&': { color: 'var(--re-text)', fontSize: 'var(--re-size)', fontFamily: 'var(--re-font)', backgroundColor: 'transparent' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: 'var(--re-line-height)', overflow: 'visible' },
  '.cm-content': { padding: '0', minHeight: 'var(--re-min-height)', caretColor: 'var(--re-accent)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  '.cm-placeholder': { color: 'var(--re-placeholder)' },
  '.re-line': { padding: '0', paddingLeft: 'calc(var(--re-inset, 0em) + var(--re-lead, 0em))' },
  // Headings' sizes, as the note page's (28, 24, 21 and 19 for text of 18).
  '.re-h1': { fontSize: '1.556em', lineHeight: '1.29', fontWeight: '800' },
  '.re-h2': { fontSize: '1.333em', lineHeight: '1.33', fontWeight: '700' },
  '.re-h3': { fontSize: '1.167em', lineHeight: '1.38', fontWeight: '700' },
  '.re-h4': { fontSize: '1.056em', lineHeight: '1.42', fontWeight: '600' },
  '.re-center': { textAlign: 'center' },
  '.re-right': { textAlign: 'right' },
  '.re-marker': { display: 'inline-block', width: 'var(--re-marker)', marginLeft: 'calc(-1 * var(--re-marker))', color: 'var(--re-accent)', fontWeight: '600', textAlign: 'left', textIndent: '0' },
  '.re-check': {
    display: 'inline-flex',
    width: '1.05em',
    height: '1.05em',
    boxSizing: 'border-box',
    alignItems: 'center',
    justifyContent: 'center',
    verticalAlign: '-0.15em',
    border: '2px solid var(--re-accent)',
    borderRadius: '0.28em',
    color: 'var(--re-page)',
    cursor: 'pointer',
    lineHeight: '1',
    userSelect: 'none',
  },
  '.re-checked': { backgroundColor: 'var(--re-accent)' },
  '.re-bold': { fontWeight: '700' },
  '.re-h1 .re-bold': { fontWeight: '800' },
  '.re-italic': { fontStyle: 'italic' },
  '.re-under': { textDecoration: 'underline' },
  '.re-strike': { textDecoration: 'line-through' },
  '.re-under-strike': { textDecoration: 'underline line-through' },
  '.re-highlight': { backgroundColor: 'var(--re-highlight)', borderRadius: '0.2em' },
  '.re-code': { fontFamily: 'ui-monospace, Menlo, Consolas, monospace', fontSize: '0.9em', backgroundColor: 'var(--re-code)', borderRadius: '0.25em' },
  '.re-kind-code': {
    padding: '0 0.6em',
    fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
    fontSize: '0.889em',
    backgroundColor: 'var(--re-code)',
  },
  '.re-link': { color: 'var(--re-link)' },
  '.re-faded': { color: 'var(--re-secondary)' },
  '.re-serif': { fontFamily: 'Georgia, "Times New Roman", serif' },
  '.re-flag': { color: 'var(--re-accent)', fontSize: '0.85em', padding: '0 0.1em' },
  '.re-chip': { display: 'inline-block', padding: '0 0.6em', marginRight: '0.4em', borderRadius: '0.5em', backgroundColor: 'var(--re-chip)', color: 'var(--re-chip-ink)', fontSize: '0.8em', fontWeight: '600' },
  '.re-kind-fence, .re-kind-divider': { height: 'calc(var(--re-size) * 0.45)', lineHeight: '0', overflow: 'hidden' },
  '.re-kind-divider': { height: '0' },
  '.re-kind-rule': {
    height: 'calc(var(--re-size) * 1.3)',
    overflow: 'hidden',
    background: 'linear-gradient(var(--re-line), var(--re-line)) center / 100% 1px no-repeat',
  },
  '.re-box': { '--re-inset': `${BOX_INSET}em`, paddingRight: '0.75em', boxShadow: 'inset 3px 0 0 var(--re-box-ink)', backgroundColor: 'var(--re-box-fill)' },
  '.re-good': { '--re-box-ink': 'var(--re-good-ink)', '--re-box-fill': 'var(--re-good-fill)' },
  '.re-bad': { '--re-box-ink': 'var(--re-bad-ink)', '--re-box-fill': 'var(--re-bad-fill)' },
  '.re-note': { '--re-box-ink': 'var(--re-note-ink)', '--re-box-fill': 'var(--re-note-fill)' },
  '.re-kind-title': { color: 'var(--re-box-ink)', fontWeight: '700' },
  // The clear edge keeps a box off what is above it (lines can't have margins here).
  '.re-top': { borderTop: '0.4em solid transparent', backgroundClip: 'padding-box', borderTopRightRadius: '1em' },
  '.re-kind-title.re-top': { paddingTop: '0.3em' },
  '.re-bottom': { borderBottomRightRadius: '0.6em', borderBottomLeftRadius: '0.2em' },
  // A table: its cells side by side, narrower when the page is, each line of it as tall as its tallest cell.
  '.re-kind-row': { display: 'flex', alignItems: 'stretch' },
  '.re-cell': {
    flexGrow: '0',
    flexShrink: '1',
    flexBasis: 'var(--re-column)',
    // A short column keeps its width when the page is narrow, and the long ones wrap.
    minWidth: 'min(var(--re-column), 6em)',
    boxSizing: 'border-box',
    padding: '0.15em 0.35em',
    borderRight: '1px solid var(--re-line)',
    borderBottom: '1px solid var(--re-line)',
  },
  '.re-kind-row > .re-cell:first-of-type': { borderLeft: '1px solid var(--re-line)' },
  '.re-first > .re-cell': { borderTop: '1px solid var(--re-line)' },
  '.re-head': { backgroundColor: 'var(--re-chip)' },
});

export type MarkdownViewOptions = {
  parent: HTMLElement;
  text: string;
  label: string;
  placeholder?: string;
  measure: Measure;
  /** The text changed by typing (or a tick), not by `setMarkdown`. */
  onChange: (text: string) => void;
  onSelect: (selection: Selection) => void;
  onFocus: () => void;
  onBlur: () => void;
  /** A shortcut was pressed; false when nothing uses it here. */
  onShortcut: (key: EditorShortcut) => boolean;
  shown?: Shown;
  /** Where the room kept for each table is, from the box's top left (px): at first, and whenever it moves. */
  onGaps?: (places: GapPlace[]) => void;
  onEnterGap?: EnterGap;
};
export type GapPlace = { top: number; left: number };

/** Where the room kept for each table is. */
function gapPlaces(view: EditorView): GapPlace[] {
  const { gapsAt, lines } = view.state.field(formatting);
  const size = parseFloat(getComputedStyle(view.contentDOM).fontSize) || 0;
  return gapsAt.map(({ from: at }) => ({
    top: Math.round(view.lineBlockAt(at).top),
    // In a coloured box, inside its bar.
    left: lines[planIndex(lines, at)]?.box ? Math.round(size * BOX_INSET) : 0,
  }));
}

export function createMarkdownView(options: MarkdownViewOptions): EditorView {
  const shortcut = (key: string, name: EditorShortcut) => ({ key, run: () => options.onShortcut(name) });
  let told = '';
  const tellGaps = (view: EditorView) =>
    view.requestMeasure({
      key: 'gaps',
      read: gapPlaces,
      write: (places) => {
        const now = JSON.stringify(places);
        if (now === told) return;
        told = now;
        options.onGaps?.(places);
      },
    });
  const made = new EditorView({
    parent: options.parent,
    state: EditorState.create({
      doc: options.text,
      selection: { anchor: options.text.length },
      extensions: [
        // Only "\n" ends a line, so places in the text are the same here as in the app's.
        EditorState.lineSeparator.of('\n'),
        EditorView.clipboardInputFilter.of((text) => text.replace(/\r\n?/g, '\n')),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          'aria-label': options.label,
          'aria-multiline': 'true',
          spellcheck: 'true',
          autocorrect: 'on',
          autocapitalize: 'sentences',
        }),
        options.placeholder ? placeholder(options.placeholder) : [],
        measuring.of(options.measure),
        shown.init(() => options.shown ?? { cell: null, gaps: null }),
        options.onEnterGap ? enteringGap.of(options.onEnterGap) : [],
        formatting,
        steppingOverMarks,
        keepingTables,
        theme,
        keymap.of([
          motion('ArrowLeft', char(false), 'back'),
          motion('ArrowRight', char(true), 'on'),
          motion('Mod-ArrowLeft', word(false), 'jump', 'Alt-ArrowLeft'),
          motion('Mod-ArrowRight', word(true), 'jump', 'Alt-ArrowRight'),
          motion('ArrowUp', vertical(false), 'up'),
          motion('ArrowDown', vertical(true), 'down'),
          motion('Home', side(false), 'jump', 'Cmd-ArrowLeft'),
          motion('End', side(true), 'jump', 'Cmd-ArrowRight'),
          motion('Mod-Home', noteEnd(false), 'jump', 'Cmd-ArrowUp'),
          motion('Mod-End', noteEnd(true), 'jump', 'Cmd-ArrowDown'),
          { key: 'Enter', run: enter, shift: enter },
          { key: 'Backspace', run: backspace, shift: backspace },
          { key: 'Delete', run: deleteForward },
          { key: 'Mod-Backspace', mac: 'Alt-Backspace', run: deleteWord(false) },
          { key: 'Mod-Delete', mac: 'Alt-Delete', run: deleteWord(true) },
          { key: 'Mod-a', run: selectAll },
          shortcut('Mod-z', 'undo'),
          shortcut('Mod-Shift-z', 'redo'),
          shortcut('Mod-y', 'redo'),
          shortcut('Mod-b', 'bold'),
          shortcut('Mod-i', 'italic'),
          shortcut('Mod-u', 'underline'),
          shortcut('Escape', 'escape'),
        ]),
        EditorView.domEventHandlers({
          focus: () => options.onFocus(),
          blur: () => options.onBlur(),
          // Undo from the browser's own menu, or a phone's shake.
          beforeinput: (event) => {
            const key = event.inputType === 'historyUndo' ? 'undo' : event.inputType === 'historyRedo' ? 'redo' : null;
            if (!key) return false;
            event.preventDefault();
            options.onShortcut(key);
            return true;
          },
        }),
        EditorView.updateListener.of((update) => {
          const app = update.transactions.some((tr) => tr.annotation(fromApp));
          if (update.docChanged && !app) options.onChange(update.state.doc.toString());
          if (update.docChanged || update.selectionSet) {
            const { from, to } = update.state.selection.main;
            options.onSelect({ start: from, end: to });
          }
          if (update.docChanged || update.geometryChanged || update.heightChanged || update.transactions.some((tr) => tr.effects.some((e) => e.is(showAs)))) {
            tellGaps(update.view);
          }
        }),
      ],
    }),
  });
  if (options.shown?.gaps) tellGaps(made);
  return made;
}

/** The cell's side changed, or the tables' heights did. */
export function setShown(view: EditorView, as: Shown) {
  const now = view.state.field(shown);
  const same =
    now.cell?.align === as.cell?.align &&
    now.cell?.bold === as.cell?.bold &&
    (now.gaps === null) === (as.gaps === null) &&
    now.gaps?.length === as.gaps?.length &&
    (now.gaps ?? []).every((height, k) => height === as.gaps?.[k]);
  if (!same) view.dispatch({ effects: showAs.of(as) });
}

/** The app's text and cursor (after a command, undo, or a note opening): only what differs is replaced. */
export function setMarkdown(view: EditorView, text: string, selection?: Selection) {
  const now = view.state.doc.toString();
  let changes: TransactionSpec['changes'];
  if (now !== text) {
    const most = Math.min(now.length, text.length);
    let head = 0;
    while (head < most && now[head] === text[head]) head++;
    let tail = 0;
    while (tail < most - head && now[now.length - 1 - tail] === text[text.length - 1 - tail]) tail++;
    changes = { from: head, to: now.length - tail, insert: text.slice(head, text.length - tail) };
  }
  if (!changes && !selection) return;
  const at = (n: number) => Math.min(text.length, Math.max(0, n));
  view.dispatch({
    changes,
    ...(selection ? { selection: { anchor: at(selection.start), head: at(selection.end) }, scrollIntoView: true } : {}),
    annotations: fromApp.of(true),
  });
}

/** Works a table's columns out again, after the font or its size changed. */
export function measureTablesAgain(view: EditorView) {
  view.dispatch({ effects: measureAgain.of(null) });
}
