import type { Db } from '../db/client.ts';
import { parseNotePath, pickName, type NotePath } from '../share/app/note-path.ts';
import { lineMarkTokens, parseInline, parseRichText, toPlainText, type Block, type Span } from '../share/app/rich-text.ts';
import { cleanDiagrams } from './diagrams.ts';
import * as edits from './edits.ts';
import { getNote, liveRow, ToolError, type CornellRow } from './store.ts';
import { parseQuestions, tabView, updateTab, type NoteTabRow, type TabKind } from './tabs.ts';

// One part of a note, for AI apps to read or change on its own: a section (a heading and what is
// under it), the place a mark is at ("{#…}"), a Cornell row or the summary, in the note's own text
// or in one of its tabs. The app copies a part's path ("Copy path for AI", lib/note-path.ts, which
// is copied into share/app); an AI app reads the part with get_note_part and changes it with
// edit_note_part, and the rest of the note stays as it was.

/** Where a part is, as an AI app gives it: the path the app copied, and/or its pieces. */
export type PartQuery = { path?: string; noteId?: string; tabId?: string; section?: string; mark?: string };

/** The path a query names. Pieces given on their own win over the copied path's. */
export function partPath(query: PartQuery): NotePath {
  const copied = query.path?.trim() ? parseNotePath(query.path) : null;
  if (query.path?.trim() && !copied && !query.noteId?.trim()) {
    throw new ToolError('That path has no note link in it (…/note/<id>). Pass it as the app copied it, or pass note_id.');
  }
  const noteId = query.noteId?.trim() || copied?.noteId;
  if (!noteId) throw new ToolError('Pass `path` (as the app copied it) or `note_id`.');
  return {
    noteId,
    tabId: query.tabId?.trim() || copied?.tabId || null,
    section: query.section?.trim() || copied?.section || null,
    mark: query.mark?.trim() || copied?.mark || null,
  };
}

// ---------------------------------------------------------------------------------------------
// Finding a part in a text, as lines [from, to).

const HEADING = /^(#{1,4}) (.*)$/;
const FENCE_OPEN = /^:::\s*[a-z]+\b/i;
const IMAGE_LINE = /^:::\s*image\s+\S+\s*$/i;
const QUESTION_LINE = /^\s*Q:\s?(.*)$/;

const isBlank = (line: string) => line.trim() === '';
const opensFence = (line: string) => FENCE_OPEN.test(line.trim()) && !IMAGE_LINE.test(line.trim());
const closesFence = (line: string) => line.trim() === ':::';

/** Words as the app shows them: no formatting, marks or LaTeX. */
const shownWords = (written: string) =>
  parseInline(written)
    .map((s) => s.text)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();

type Heading = { line: number; level: number; words: string };

/**
 * The lines that start parts of a text: its headings (not those in code or inside a ":::" block),
 * or in a questions & answers tab its "Q:" lines.
 */
function headingsOf(lines: string[], qa: boolean): Heading[] {
  const out: Heading[] = [];
  let code = false;
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    if (qa) {
      const question = QUESTION_LINE.exec(lines[i]);
      if (question) out.push({ line: i, level: 1, words: shownWords(question[1]) });
      continue;
    }
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('```')) code = !code;
    else if (code) continue;
    else if (closesFence(trimmed)) depth = Math.max(0, depth - 1);
    else if (opensFence(trimmed)) depth++;
    else if (depth === 0) {
      const heading = HEADING.exec(lines[i]);
      if (heading) out.push({ line: i, level: heading[1].length, words: shownWords(heading[2]) });
    }
  }
  return out;
}

/** Where the section a heading starts ends: at the next heading as high as it, or the end. */
function sectionEnd(headings: Heading[], k: number, lineCount: number): number {
  return headings.slice(k + 1).find((h) => h.level <= headings[k].level)?.line ?? lineCount;
}

/** Where the ":::" block opened at `start` ends (its closing line), as the app reads it. */
function fenceEnd(lines: string[], start: number): number {
  let depth = 0;
  for (let i = start + 1; i < lines.length; i++) {
    if (closesFence(lines[i])) {
      if (depth === 0) return i;
      depth--;
    } else if (opensFence(lines[i])) depth++;
  }
  return lines.length - 1;
}

type FoundMark = { label: string; line: number; nth: number };

/** The marks in a text, in reading order, named as the app names them. */
function marksOf(text: string): FoundMark[] {
  const out: FoundMark[] = [];
  const visitSpans = (spans: Span[]) => {
    for (const span of spans) if (span.mark) out.push({ label: span.mark.label, line: span.mark.line, nth: span.mark.nth });
  };
  const visit = (blocks: Block[]) => {
    for (const block of blocks) {
      visitSpans(block.spans);
      for (const row of [...(block.header ? [block.header] : []), ...(block.rows ?? [])]) for (const cell of row) visitSpans(cell);
      visit(block.children ?? []);
    }
  };
  visit(parseRichText(text));
  return out;
}

/** A mark as written ("{#Causes}", "{#}"), for comparing what a change keeps. */
function tokensIn(lines: string[]): string[] {
  return lines.flatMap((line) => lineMarkTokens(line).map((t) => `{#${t.label}}`));
}

/** Of `before`, those `after` doesn't have (as many times as they are missing). */
function missing(before: string[], after: string[]): string[] {
  const left = [...after];
  return before.filter((token) => {
    const at = left.indexOf(token);
    if (at === -1) return true;
    left.splice(at, 1);
    return false;
  });
}

export { pickName };

/** Lines [from, to) of one text. `keep` is its heading line, kept when the part is replaced by text without one. */
export type Range = { from: number; to: number; keep: string | null; token: string | null };

/** The section a heading starts. */
const sectionRange = (lines: string[], headings: Heading[], k: number): Range => ({
  from: headings[k].line,
  to: sectionEnd(headings, k, lines.length),
  keep: lines[headings[k].line],
  token: null,
});

/**
 * The part a mark is at: on a heading, its section; on a ":::" block's first line, the block; else
 * the lines around it up to a blank line or heading (its paragraph, list or table). The mark is kept
 * when the part is replaced.
 */
function markRange(lines: string[], headings: Heading[], mark: FoundMark, qa: boolean): Range {
  const k = headings.findIndex((h) => h.line === mark.line);
  if (k >= 0) return sectionRange(lines, headings, k);
  if (qa) {
    // The question and answer it is in.
    const owner = headings.findLastIndex((h) => h.line < mark.line);
    if (owner >= 0) return sectionRange(lines, headings, owner);
  }
  const written = lineMarkTokens(lines[mark.line])[mark.nth];
  const token = written ? lines[mark.line].slice(written.start, written.end) : null;
  if (opensFence(lines[mark.line])) return { from: mark.line, to: fenceEnd(lines, mark.line) + 1, keep: null, token };
  const stops = (line: string) => isBlank(line) || HEADING.test(line) || opensFence(line) || closesFence(line) || line.trim().startsWith('```');
  let from = mark.line;
  while (from > 0 && !stops(lines[from - 1])) from--;
  let to = mark.line + 1;
  while (to < lines.length && !stops(lines[to])) to++;
  return { from, to, keep: null, token };
}

/** The heading a line is under, if any. */
function sectionOf(headings: Heading[], line: number): string | null {
  return headings.findLast((h) => h.line <= line)?.words ?? null;
}

// ---------------------------------------------------------------------------------------------
// A note or tab as texts ("fields"), and the part of them a path names.

type Doc = {
  noteId: string;
  title: string;
  folder: string;
  tab: { id: string; title: string; kind: TabKind } | null;
  /** The texts in reading order: "body"; "cue:<i>", "notes:<i>" and "summary"; or a tab's "content". */
  fields: { key: string; text: string }[];
  cornell: boolean;
  qa: boolean;
  /** A quiz tab's questions, which aren't text (update_note_tab changes them). */
  quiz: { questions: unknown[]; inQuizzes: boolean; inMemories: boolean } | null;
};

const QUIZ_TAB = 'A quiz tab’s questions are changed with update_note_tab: pass them all, each with its `id` from get_note.';

async function loadDoc(db: Db, userId: string, path: NotePath): Promise<Doc> {
  const note = await getNote(db, userId, path.noteId);
  const base = { noteId: note.id, title: note.title, folder: note.folder, cornell: false, qa: false, quiz: null };
  if (path.tabId) {
    const tab = await liveRow<NoteTabRow>(db, userId, 'note_tabs', path.tabId);
    if (!tab || tab.note_id !== note.id) {
      throw new ToolError(`The note "${note.title}" has no tab with id ${path.tabId} (it may have been deleted). get_note lists its tabs.`);
    }
    const view = tabView(tab);
    return {
      ...base,
      tab: { id: tab.id, title: tab.title, kind: tab.kind },
      fields: tab.kind === 'quiz' ? [] : [{ key: 'content', text: tab.body }],
      qa: tab.kind === 'qa',
      quiz: tab.kind === 'quiz' ? { questions: view.questions ?? [], inQuizzes: view.inQuizzes ?? true, inMemories: view.inMemories ?? false } : null,
    };
  }
  if ('handwritten' in note) throw new ToolError(note.handwritten ?? 'This note is handwritten.');
  if ('cornellRows' in note && note.cornellRows) {
    const rows: CornellRow[] = note.cornellRows;
    return {
      ...base,
      tab: null,
      cornell: true,
      fields: [
        ...rows.flatMap((row, i) => [
          { key: `cue:${i}`, text: row.cue },
          { key: `notes:${i}`, text: row.notes },
        ]),
        { key: 'summary', text: note.summary ?? '' },
      ],
    };
  }
  return { ...base, tab: null, fields: [{ key: 'body', text: 'body' in note ? (note.body ?? '') : '' }] };
}

/** What a path names in a note or tab. `field` null: the whole of a Cornell note. */
type Part = {
  kind: 'note' | 'tab' | 'section' | 'mark' | 'row' | 'summary' | 'question';
  field: string | null;
  range: Range;
  /** Its name: the section's heading, the mark's name, the row's cue or the question. */
  name: string | null;
  /** For a mark: the section it is in. */
  inSection: string | null;
};

const rowOf = (key: string) => (key.startsWith('cue:') || key.startsWith('notes:') ? Number(key.split(':')[1]) : null);
const textOf = (doc: Doc, key: string) => doc.fields.find((f) => f.key === key)?.text ?? '';
const linesOf = (doc: Doc, key: string) => textOf(doc, key).split('\n');

/** A whole text, without a first heading that only repeats the note's title (the app shows the title above it). */
function wholeRange(lines: string[], title: string | null): Range {
  const first = lines.findIndex((line) => !isBlank(line));
  const heading = first >= 0 ? HEADING.exec(lines[first].trim()) : null;
  const simplify = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();
  if (title !== null && heading && simplify(toPlainText(heading[1])) === simplify(title)) {
    let from = first + 1;
    while (from < lines.length && isBlank(lines[from])) from++;
    return { from, to: lines.length, keep: null, token: null };
  }
  return { from: 0, to: lines.length, keep: null, token: null };
}

const quoteList = (names: string[]) => names.map((n) => `"${n}"`).join(', ');

/** The parts a doc's path can name: its sections (headings, cues, questions) and marks. */
function outline(doc: Doc): { sections: string[]; marks: string[] } {
  const sections: string[] = [];
  const marks: string[] = [];
  for (const field of doc.fields) {
    const lines = field.text.split('\n');
    if (field.key.startsWith('cue:')) {
      if (field.text.trim()) sections.push(shownWords(field.text));
    } else {
      if (field.key === 'summary' && field.text.trim()) sections.push('Summary');
      sections.push(...headingsOf(lines, doc.qa).map((h) => h.words));
    }
    marks.push(...marksOf(field.text).map((m) => m.label));
  }
  return { sections: sections.filter(Boolean), marks };
}

function locate(doc: Doc, path: NotePath): Part {
  const where = doc.tab ? `The tab "${doc.tab.title}"` : `The note "${doc.title}"`;
  const { sections, marks } = outline(doc);
  if (path.section) {
    const found = findSection(doc, path.section);
    if (found) return found;
    if (!path.mark) {
      throw new ToolError(
        `${where} has no ${doc.qa ? 'question' : 'section'} "${path.section}". ` +
          (sections.length ? `Its ${doc.qa ? 'questions' : 'sections'}: ${quoteList(sections.slice(0, 60))}. ` : `It has no ${doc.qa ? 'questions' : 'headings'}. `) +
          'Pass one of them as `section`, or leave it out for the whole text (to add a new section, append it there with its heading).',
      );
    }
  }
  if (path.mark) {
    const found = findMark(doc, path.mark);
    if (found) return found;
    throw new ToolError(
      `${where} has no mark "${path.mark}" (it may have been removed). ` +
        (marks.length ? `Its marks: ${quoteList(marks.slice(0, 60))}.` : 'It has no marks.'),
    );
  }
  if (doc.cornell) return { kind: 'note', field: null, range: { from: 0, to: 0, keep: null, token: null }, name: null, inSection: null };
  const key = doc.fields[0].key;
  return {
    kind: doc.tab ? 'tab' : 'note',
    field: key,
    range: wholeRange(linesOf(doc, key), doc.tab ? null : doc.title),
    name: null,
    inSection: null,
  };
}

function findSection(doc: Doc, wanted: string): Part | null {
  if (doc.cornell) {
    const rows = doc.fields.filter((f) => f.key.startsWith('cue:'));
    const cue = pickName(
      rows.map((f) => shownWords(f.text)),
      wanted,
    );
    if (typeof cue === 'number') {
      const row = rowOf(rows[cue].key);
      return rowPart(doc, row ?? 0);
    }
    const summary = textOf(doc, 'summary');
    if (/^\s*summary\s*$/i.test(wanted) && summary.trim()) {
      return { kind: 'summary', field: 'summary', range: { from: 0, to: summary.split('\n').length, keep: null, token: null }, name: 'Summary', inSection: null };
    }
  }
  // Headings (or questions) in the texts.
  const all = doc.fields
    .filter((f) => !f.key.startsWith('cue:'))
    .flatMap((f) => {
      const lines = f.text.split('\n');
      const headings = headingsOf(lines, doc.qa);
      return headings.map((h, k) => ({ key: f.key, lines, headings, k, words: h.words }));
    });
  const picked = pickName(
    all.map((h) => h.words),
    wanted,
  );
  if (typeof picked !== 'number') return null;
  const h = all[picked];
  return { kind: doc.qa ? 'question' : 'section', field: h.key, range: sectionRange(h.lines, h.headings, h.k), name: h.words, inSection: null };
}

function rowPart(doc: Doc, row: number): Part {
  const notes = textOf(doc, `notes:${row}`);
  return {
    kind: 'row',
    field: `notes:${row}`,
    range: { from: 0, to: notes.split('\n').length, keep: null, token: null },
    name: shownWords(textOf(doc, `cue:${row}`)) || `Row ${row + 1}`,
    inSection: null,
  };
}

function findMark(doc: Doc, wanted: string): Part | null {
  const all = doc.fields.flatMap((f) => marksOf(f.text).map((mark) => ({ key: f.key, mark })));
  const picked = pickName(
    all.map((m) => m.mark.label),
    wanted,
  );
  if (typeof picked !== 'number') return null;
  const { key, mark } = all[picked];
  const row = rowOf(key);
  if (key.startsWith('cue:') && row !== null) return { ...rowPart(doc, row), kind: 'mark', name: mark.label, inSection: shownWords(textOf(doc, key)) };
  const lines = linesOf(doc, key);
  const headings = headingsOf(lines, doc.qa);
  return {
    kind: 'mark',
    field: key,
    range: markRange(lines, headings, mark, doc.qa),
    name: mark.label,
    inSection: sectionOf(headings, mark.line) ?? (row !== null ? shownWords(textOf(doc, `cue:${row}`)) : key === 'summary' ? 'Summary' : null),
  };
}

function describe(doc: Doc, part: Part): string {
  switch (part.kind) {
    case 'note':
      return 'the whole note';
    case 'tab':
      return `the whole tab "${doc.tab?.title ?? ''}"`;
    case 'section':
      return `the section "${part.name}"`;
    case 'question':
      return `the question "${part.name}"`;
    case 'mark':
      return `the part at the mark "${part.name}"`;
    case 'row':
      return `the Cornell row "${part.name}"`;
    case 'summary':
      return 'the summary';
  }
}

const partText = (doc: Doc, part: Part) =>
  part.field === null ? '' : linesOf(doc, part.field).slice(part.range.from, part.range.to).join('\n').trim();

// ---------------------------------------------------------------------------------------------
// Reading a part.

export async function getPart(db: Db, userId: string, query: PartQuery) {
  const path = partPath(query);
  const doc = await loadDoc(db, userId, path);
  const note = { id: doc.noteId, title: doc.title, folder: doc.folder };
  const tab = doc.tab ? { id: doc.tab.id, title: doc.tab.title, kind: doc.tab.kind } : null;
  if (doc.quiz) return { note, tab, part: `the whole quiz tab "${doc.tab?.title ?? ''}"`, ...doc.quiz, howToChange: QUIZ_TAB };
  const part = locate(doc, path);
  const { sections, marks } = outline(doc);
  const row = part.field === null ? null : rowOf(part.field);
  return {
    note,
    tab,
    part: describe(doc, part),
    ...(part.inSection ? { inSection: part.inSection } : {}),
    ...(part.field === null
      ? {
          cornellRows: doc.fields
            .filter((f) => f.key.startsWith('cue:'))
            .map((f) => ({ cue: f.text, notes: textOf(doc, `notes:${rowOf(f.key)}`) })),
          summary: textOf(doc, 'summary'),
        }
      : { ...(row !== null ? { cue: textOf(doc, `cue:${row}`) } : {}), text: partText(doc, part) }),
    sections,
    marks,
    howToChange:
      part.field === null
        ? 'For a Cornell note, pass a row’s cue (or "Summary") as `section` to edit_note_part to change that part, or use ' +
          '`replace_text` on the whole note. update_note changes all its rows at once.'
        : `edit_note_part with the same path changes only ${describe(doc, part)}; the rest of the ${tab ? 'tab' : 'note'} stays as it is.`,
  };
}

// ---------------------------------------------------------------------------------------------
// Changing a part.

export type PartAction = 'replace' | 'append' | 'prepend' | 'replace_text' | 'delete';
export type PartEdit = { action: PartAction; text?: string; find?: string; removeMarks?: boolean };

/** Lines without blank ones at the start and end. */
function trimmedLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && isBlank(lines[0])) lines.shift();
  while (lines.length && isBlank(lines[lines.length - 1])) lines.pop();
  return lines;
}

const LIST_LINE = /^\s*(?:- |• |\d+\. )/;
/** Whether a blank line goes between two lines: not between the items of a list. */
const apart = (above: string | undefined, below: string | undefined) =>
  above !== undefined && below !== undefined && !isBlank(above) && !isBlank(below) && !(LIST_LINE.test(above) && LIST_LINE.test(below));

/** `lines` with [from, to) replaced by `add`, set apart from the text around it by a blank line. */
export function splice(lines: string[], from: number, to: number, add: string[]): string[] {
  const before = lines.slice(0, from);
  const after = lines.slice(to);
  if (add.length === 0) {
    while (after.length && isBlank(after[0]) && (before.length === 0 || isBlank(before[before.length - 1]))) after.shift();
    return [...before, ...after];
  }
  return [
    ...before,
    ...(apart(before[before.length - 1], add[0]) ? [''] : []),
    ...add,
    ...(apart(add[add.length - 1], after[0]) ? [''] : []),
    ...after,
  ];
}

/** A line with a mark put in front of its words (after a heading's "#", a list's "- " or "1. "). */
function withMarkFirst(line: string, token: string): string {
  const prefix = /^(#{1,4} |- |• |\d+\. |\s*)/.exec(line)?.[0] ?? '';
  return `${line.slice(0, prefix.length)}${token} ${line.slice(prefix.length)}`;
}

const DROPPED_MARKS = (tokens: string[]) =>
  `The new text leaves out ${tokens.length === 1 ? 'a mark' : `${tokens.length} marks`} the student made: ${tokens.join(', ')}. ` +
  'Put each back just before the words it was in front of (marks are places the student comes back to), or pass ' +
  'remove_marks: true if the student asked for them to go.';

const needText = (edit: PartEdit): string => {
  const text = edit.text ?? '';
  if (!text.trim()) throw new ToolError(`\`text\` is needed for "${edit.action}".`);
  return text;
};

/**
 * A text's lines after an edit of its part [range.from, range.to). In a questions & answers tab
 * (`qa`) a part is a "Q:" line and its "A:" answer.
 */
export function editLines(lines: string[], range: Range, edit: PartEdit, kind: Part['kind'], qa = false): string[] {
  const { from, to } = range;
  const startsPart = (line: string) => (qa ? QUESTION_LINE.test(line) : HEADING.test(line));
  switch (edit.action) {
    case 'replace': {
      let add = trimmedLines(needText(edit));
      if (range.keep !== null && qa && !startsPart(add[0] ?? '')) {
        // A new answer to the same question.
        add = [range.keep, ...(/^\s*A:/.test(add[0]) ? add : [`A: ${add[0]}`, ...add.slice(1)])];
      } else if (range.keep !== null) {
        // A section: its heading stays unless the new text starts with one, and the heading's marks with it.
        if (!startsPart(add[0] ?? '')) add = [range.keep, '', ...add];
        else if (lineMarkTokens(add[0]).length === 0) {
          const marks = lineMarkTokens(range.keep).map((t) => range.keep!.slice(t.start, t.end));
          if (marks.length) add = [`${add[0]} ${marks.join(' ')}`, ...add.slice(1)];
        }
      }
      if (range.token && !add.some((line) => line.includes(range.token!))) add = [withMarkFirst(add[0], range.token), ...add.slice(1)];
      const dropped = missing(tokensIn(lines.slice(from, to)), tokensIn(add));
      if (dropped.length && !edit.removeMarks) throw new ToolError(DROPPED_MARKS(dropped));
      // The blank lines after the part stay, so it is set apart from what follows as it was.
      let end = to;
      while (end > from && isBlank(lines[end - 1])) end--;
      return [...lines.slice(0, from), ...add, ...lines.slice(end)];
    }
    case 'append': {
      let at = to;
      while (at > from + 1 && isBlank(lines[at - 1])) at--;
      return splice(lines, at, at, trimmedLines(needText(edit)));
    }
    case 'prepend': {
      // Under a section's heading; else (and before a question) before the part.
      const at = range.keep !== null && !qa ? from + 1 : from;
      return splice(lines, at, at, trimmedLines(needText(edit)));
    }
    case 'replace_text': {
      const find = edit.find ?? '';
      if (!find.trim()) throw new ToolError('`find` is needed for "replace_text": the exact words to change, as get_note_part gave them.');
      const replacement = edit.text ?? '';
      const part = lines.slice(from, to).join('\n');
      const count = part.split(find).length - 1;
      if (count === 0) {
        throw new ToolError(
          `"${find.length > 80 ? `${find.slice(0, 80)}…` : find}" is not in this part. Read it with get_note_part and copy the words exactly (with their formatting).`,
        );
      }
      if (count > 1) throw new ToolError(`"${find}" is in this part ${count} times: include more of the words around the one to change.`);
      const dropped = missing(tokensIn(find.split('\n')), tokensIn(replacement.split('\n')));
      if (dropped.length && !edit.removeMarks) throw new ToolError(DROPPED_MARKS(dropped));
      return [...lines.slice(0, from), ...part.replace(find, () => replacement).split('\n'), ...lines.slice(to)];
    }
    case 'delete': {
      if (kind === 'note' || kind === 'tab') {
        throw new ToolError('To delete a whole note use delete_notes, and a whole tab delete_note_tabs: only when the student asks.');
      }
      return splice(lines, from, to, []);
    }
  }
}

/** Changes one part of a note or tab and saves it, leaving the rest as it was. */
export async function editPart(db: Db, userId: string, query: PartQuery, edit: PartEdit, appName: string) {
  const path = partPath(query);
  const doc = await loadDoc(db, userId, path);
  if (doc.quiz) throw new ToolError(QUIZ_TAB);
  const part = locate(doc, path);
  const changed = new Map<string, string>();

  if (part.field === null) {
    // A whole Cornell note: only replace_text, in whichever of its texts has the words.
    if (edit.action !== 'replace_text') {
      throw new ToolError(
        'A Cornell note is rows: pass a row’s cue (or "Summary") as `section` to change that part, use `replace_text` on ' +
          'the whole note, or update_note to change all its rows.',
      );
    }
    const find = edit.find ?? '';
    const holders = doc.fields.filter((f) => find.trim() && f.text.includes(find));
    if (holders.length !== 1 || holders[0].text.split(find).length !== 2) {
      throw new ToolError(
        holders.length === 0
          ? `"${find}" is not in the note. Read it with get_note_part and copy the words exactly.`
          : `"${find}" is in the note more than once: include more of the words around the one to change.`,
      );
    }
    const field = holders[0];
    const lines = field.text.split('\n');
    changed.set(field.key, editLines(lines, { from: 0, to: lines.length, keep: null, token: null }, edit, 'section').join('\n'));
  } else if (part.kind === 'row' && edit.action === 'delete') {
    const row = rowOf(part.field) ?? 0;
    changed.set(`cue:${row}`, '');
    changed.set(`notes:${row}`, '');
  } else {
    changed.set(part.field, editLines(linesOf(doc, part.field), part.range, edit, part.kind, doc.qa).join('\n'));
  }

  await save(db, userId, doc, changed, appName);
  return {
    noteId: doc.noteId,
    ...(doc.tab ? { tabId: doc.tab.id, tab: doc.tab.title } : {}),
    changed: describe(doc, part),
    action: edit.action,
  };
}

async function save(db: Db, userId: string, doc: Doc, changed: Map<string, string>, appName: string) {
  if (doc.tab) {
    const content = changed.get('content') ?? textOf(doc, 'content');
    if (doc.qa) {
      const questions = parseQuestions(content);
      if (!questions.length) {
        throw new ToolError('A questions & answers tab is "Q: …" lines, each with an "A: …" line under it: the change would leave none.');
      }
      return updateTab(db, userId, doc.tab.id, { questions });
    }
    if (!content.trim()) throw new ToolError('The change would leave the tab empty. To delete the tab, use delete_note_tabs (only when the student asks).');
    return updateTab(db, userId, doc.tab.id, { content: cleanDiagrams(content, 'the tab') });
  }
  if (doc.cornell) {
    const rows = doc.fields
      .filter((f) => f.key.startsWith('cue:'))
      .map((f) => {
        const row = rowOf(f.key) ?? 0;
        return {
          cue: changed.get(f.key) ?? f.text,
          notes: cleanDiagrams(changed.get(`notes:${row}`) ?? textOf(doc, `notes:${row}`), `Cornell row ${row + 1}`) ?? '',
        };
      });
    return edits.updateNote(
      db,
      userId,
      doc.noteId,
      { cornellRows: rows, ...(changed.has('summary') ? { summary: cleanDiagrams(changed.get('summary'), 'the summary') ?? '' } : {}) },
      appName,
    );
  }
  return edits.updateNote(db, userId, doc.noteId, { body: cleanDiagrams(changed.get('body') ?? textOf(doc, 'body'), 'body') ?? '' }, appName);
}
