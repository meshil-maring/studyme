// Text picked in the textbook reader, found again in the note's own text: the reader only knows
// what it shows (numbered headings, typeset maths), so the picked words are matched against the
// note's words, and where the selection was on the page settles which match when there are several.
import type { Note } from '@/data/types';
import { highlightLines, highlightRange, removeHighlight, type HighlightWord } from '@/lib/highlight';
import { bodyWithoutTitle } from '@/lib/notes';
import { MARK_TOKEN, withLinksAsWords } from '@/lib/rich-text';
import type { QuizQuestion } from '@/lib/quiz';
import { BLANK } from '@/lib/tab-quiz';

/** The body, the summary, a Cornell row's notes (its index), or a Cornell row's cue. */
export type PartKey = 'body' | 'summary' | number | { cue: number };
/** A part of the note that can be highlighted: the text, a Cornell row's notes, or the summary. */
export type Part = { key: PartKey; label?: string; text: string; from: number };

export function noteParts(note: Note): Part[] {
  if (note.style !== 'cornell') {
    // A first heading that only repeats the title isn't shown; what is shown is the end of the body.
    const from = note.body.length - bodyWithoutTitle(note.body, note.title).length;
    return [{ key: 'body', text: note.body, from }];
  }
  return [
    ...note.rows.map((row, i) => ({ key: i, label: row.cue, text: row.notes, from: 0 })),
    ...(note.summary ? [{ key: 'summary' as const, label: 'Summary', text: note.summary, from: 0 }] : []),
  ];
}

/**
 * Where picked text can be: the note's parts, and a Cornell note's cues (shown as its headings),
 * in reading order (the order the textbook reader shows them in).
 */
export function searchedParts(note: Note): Part[] {
  const parts = noteParts(note);
  if (note.style !== 'cornell') return parts;
  return parts.flatMap((part) =>
    typeof part.key === 'number' && note.rows[part.key].cue.trim()
      ? [{ key: { cue: part.key }, text: note.rows[part.key].cue, from: 0 }, part]
      : [part],
  );
}

export function withPart(note: Note, key: PartKey, text: string): Note {
  if (key === 'body') return { ...note, body: text };
  if (key === 'summary') return { ...note, summary: text };
  if (typeof key === 'object') {
    // A cue is a heading: one line.
    const cue = text.replace(/\s*\n\s*/g, ' ');
    return { ...note, rows: note.rows.map((row, i) => (i === key.cue ? { ...row, cue } : row)) };
  }
  return { ...note, rows: note.rows.map((row, i) => (i === key ? { ...row, notes: text } : row)) };
}

/** What the reader says about its selection. */
export type ReaderSelection = {
  text: string;
  /** How far through the page the selection starts, 0–1; null if not known. */
  position: number | null;
  /** The title of the section it is in, if any. */
  section: string | null;
};

/** A word as compared: lower case, letters and digits only. */
export const normalizeWord = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export const selectionWords = (text: string) => text.split(/\s+/).map(normalizeWord).filter(Boolean);

type Located = { part: Part; words: HighlightWord[] };
type Indexed = { part: Part; word: HighlightWord; norm: string; index: number };

/**
 * The selection's words in the note, or null if they can't be found. `accept` can rule places out,
 * e.g. all but headings for a section's mark.
 */
export function locateSelection(
  note: Note,
  selection: ReaderSelection,
  accept?: (part: Part, words: HighlightWord[]) => boolean,
): Located | null {
  const withNumbers = selectionWords(selection.text);
  if (withNumbers.length === 0) return null;
  // A list's numbers ("1.", "2.") are shown on the page but aren't words of the text.
  const withoutNumbers = selection.text
    .split(/\s+/)
    .filter((word) => !/^\d+[.)]$/.test(word))
    .map(normalizeWord)
    .filter(Boolean);

  const searched = searchedParts(note);
  const parts = searched.map((part) => {
    const shown = part.text.slice(part.from);
    return highlightLines(shown)
      .flatMap((line) => line.words)
      .map((word) => ({ word, norm: normalizeWord(word.text) }))
      .filter((w) => w.norm !== '');
  });
  const all: Indexed[][] = [];
  let index = 0;
  searched.forEach((part, i) => {
    all.push(parts[i].map(({ word, norm }) => ({ part, word, norm, index: index++ })));
  });
  const total = Math.max(1, index);

  // A selection can start or end part way through a word.
  const matches = (words: Indexed[], at: number, want: string[]) => {
    if (at + want.length > words.length) return false;
    if (want.length === 1) return words[at].norm.includes(want[0]);
    if (!words[at].norm.endsWith(want[0])) return false;
    if (!words[at + want.length - 1].norm.startsWith(want[want.length - 1])) return false;
    for (let k = 1; k < want.length - 1; k++) if (words[at + k].norm !== want[k]) return false;
    return true;
  };

  const find = (want: string[]) => {
    const found: Indexed[][] = [];
    for (const words of all) {
      for (let at = 0; at < words.length; at++) {
        if (!matches(words, at, want)) continue;
        const run = words.slice(at, at + want.length);
        if (!accept || accept(run[0].part, run.map((w) => w.word))) found.push(run);
      }
    }
    return found;
  };

  // The page may show a few words the text doesn't have (a heading's number, a label) at either
  // end: up to three are left out, fewest first. Then the same without a list's numbers.
  let found: Indexed[][] = [];
  search: for (const wanted of [withNumbers, withoutNumbers]) {
    for (let drop = 0; drop <= Math.min(3, wanted.length - 1); drop++) {
      for (let head = 0; head <= drop; head++) {
        found = find(wanted.slice(head, wanted.length - (drop - head)));
        if (found.length > 0) break search;
      }
    }
  }
  if (found.length === 0) return null;

  // Several places say the same: take the one nearest to where the selection was on the page.
  const position = selection.position;
  const best =
    position === null
      ? found[0]
      : found.reduce((a, b) => (Math.abs(b[0].index / total - position) < Math.abs(a[0].index / total - position) ? b : a));
  return { part: best[0].part, words: best.map((w) => w.word) };
}

/**
 * The note with the selection highlighted, or, if every word picked is highlighted already,
 * with those highlights taken off. Null if the words can't be found in the note.
 */
export function toggleSelectionHighlight(note: Note, selection: ReaderSelection): Note | null {
  const located = locateSelection(note, selection);
  if (!located) return null;
  const { part, words } = located;
  let shown = part.text.slice(part.from);
  if (words.every((w) => w.mark)) {
    // Each highlight once, last first, so the places of the earlier ones don't move.
    const opens = [...new Map(words.map((w) => [w.mark!.open, w.start])).values()].sort((a, b) => b - a);
    for (const at of opens) shown = removeHighlight(shown, at);
  } else {
    shown = highlightRange(shown, words[0].start, words[words.length - 1].start);
  }
  const text = part.text.slice(0, part.from) + shown;
  return text === part.text ? null : withPart(note, part.key, text);
}

/** Marks that wrap formatted words: bold or italic, highlight, strike-through. */
const WRAP_MARK = /[*_=~]/;
const PAIRED_MARKS = ['**', '==', '~~'];

/**
 * Where the selected words are in the note's text: the part they are in, and their start and end
 * in it (after `part.from`). Formatting marks right around the selection ("**", "==") are
 * included, unless that would leave one of a pair behind.
 */
function selectionSpan(note: Note, selection: ReaderSelection) {
  const located = locateSelection(note, selection);
  if (!located) return null;
  const { part, words } = located;
  const shown = part.text.slice(part.from);
  const first = words[0];
  const last = words[words.length - 1];
  let start = first.start;
  let end = last.end;
  // Punctuation just outside the selection ("light" of "light.", "(" before a word) stays.
  const picked = selection.text.trim().split(/\s+/);
  const firstPicked = picked[0];
  const lastPicked = picked[picked.length - 1];
  const notWord = (text: string) => !/[\p{L}\p{N}]/u.test(text);
  if (last.text.length === last.end - last.start && last.text.startsWith(lastPicked) && notWord(last.text.slice(lastPicked.length))) {
    end = last.start + lastPicked.length;
  }
  if (first.text.length === first.end - first.start && first.text.endsWith(firstPicked) && notWord(first.text.slice(0, -firstPicked.length))) {
    start = first.end - firstPicked.length;
  }
  let wideStart = start;
  let wideEnd = end;
  while (wideStart > 0 && WRAP_MARK.test(shown[wideStart - 1])) wideStart--;
  while (wideEnd < shown.length && WRAP_MARK.test(shown[wideEnd])) wideEnd++;
  const removed = shown.slice(wideStart, wideEnd);
  if (PAIRED_MARKS.every((mark) => removed.split(mark).length % 2 === 1)) {
    start = wideStart;
    end = wideEnd;
  }
  return { part, shown, start, end };
}

/** The selected words as they are written in the note (with their formatting marks), or null. */
export function selectionSource(note: Note, selection: ReaderSelection): string | null {
  const span = selectionSpan(note, selection);
  return span ? span.shown.slice(span.start, span.end) : null;
}

/**
 * The note with the selected words swapped for `replacement` (e.g. the AI's rewrite of them, or
 * the student's own edit), or null if the words can't be found in the note any more (or nothing
 * changed). Formatting marks right around the selection go with it (see selectionSpan).
 */
export function replaceSelection(note: Note, selection: ReaderSelection, replacement: string): Note | null {
  const span = selectionSpan(note, selection);
  if (!span) return null;
  const { part, shown, start, end } = span;
  const text = part.text.slice(0, part.from) + shown.slice(0, start) + replacement.trim() + shown.slice(end);
  return text === part.text ? null : withPart(note, part.key, text);
}

// A list marker: "1." "2)" "(3)" "a." "b)" "(c)" "iv." "IV)", not followed by more of a word or
// number ("e.g.", "3.5"). Group 1 is the number, letter or numeral.
const MARKER_BODY = String.raw`\(?(\d{1,2}|[a-zA-Z]|[ivxIVX]{1,4})[.)]`;
const MARKER_AT = new RegExp(String.raw`(^|\s)${MARKER_BODY}(?![a-zA-Z]\.|\d)(?=\s*\S)`, 'g');
/** A marker at the start of a line, maybe without a space after it ("2.Single"). */
const LINE_MARKER = new RegExp(String.raw`^(${MARKER_BODY})(?=[^\s.)\d])`);
const STARTS_WITH_MARKER = new RegExp(String.raw`^${MARKER_BODY}\s`);

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10 };
function romanValue(text: string): number | null {
  if (!/^[ivx]+$/i.test(text)) return null;
  let total = 0;
  const digits = [...text.toLowerCase()].map((c) => ROMAN[c]);
  digits.forEach((d, i) => (total += d < (digits[i + 1] ?? 0) ? -d : d));
  return total;
}

/** The ways a marker can count: as a number, a letter or a roman numeral (keyed so kinds don't mix). */
function markerValues(label: string): { kind: string; value: number }[] {
  if (/^\d+$/.test(label)) return [{ kind: 'number', value: Number(label) }];
  const out: { kind: string; value: number }[] = [];
  const upper = label === label.toUpperCase();
  if (label.length === 1) out.push({ kind: upper ? 'LETTER' : 'letter', value: label.toLowerCase().charCodeAt(0) - 96 });
  const roman = romanValue(label);
  if (roman !== null) out.push({ kind: upper ? 'ROMAN' : 'roman', value: roman });
  return out;
}

/**
 * Where points that run on inside a line start: markers that count on from each other
 * (1, 2, 3 / a, b, c / i, ii, iii), two or more of them, so a lone "A." in a sentence stays.
 */
function pointStarts(text: string): number[] {
  type Found = { at: number; values: { kind: string; value: number }[] };
  const found: Found[] = [];
  for (const m of text.matchAll(MARKER_AT)) {
    found.push({ at: m.index + m[1].length, values: markerValues(m[2]) });
  }
  const used = new Set<number>();
  const starts: number[] = [];
  for (;;) {
    let best: number[] = [];
    for (let i = 0; i < found.length; i++) {
      if (used.has(i)) continue;
      for (const { kind, value } of found[i].values) {
        const chain = [i];
        let next = value + 1;
        for (let j = i + 1; j < found.length; j++) {
          if (used.has(j)) continue;
          if (found[j].values.some((v) => v.kind === kind && v.value === next)) {
            chain.push(j);
            next++;
          }
        }
        if (chain.length > best.length) best = chain;
      }
    }
    if (best.length < 2) return starts.sort((a, b) => a - b);
    for (const i of best) {
      used.add(i);
      starts.push(found[i].at);
    }
  }
}

/**
 * Picked text tidied for a card: each line's spaces tidied, at most one empty line between
 * paragraphs, and numbered or lettered points ("1. … 2. …", "a) … b) …", "i. … ii. …") each on a
 * line of their own, also when the note ran them together in one paragraph.
 */
export function formatPickedText(text: string): string {
  let out = text
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Last first, so the places of the earlier ones don't move.
  for (const at of pointStarts(out).reverse()) {
    if (at === 0 || out[at - 1] === '\n') continue;
    out = `${out.slice(0, at).trimEnd()}\n${out.slice(at)}`;
  }

  // "2.Single" → "2. Single".
  return out
    .split('\n')
    .map((line) => line.replace(LINE_MARKER, '$1 '))
    .join('\n');
}

/** A line of a card made from picked text. */
type CardLine = { kind: 'heading' | 'bullet' | 'number' | 'text' | 'blank'; marker?: string; text: string };

/** Words with their bold, italic and underline marks, as card text (highlights are left out). */
function styledWords(shown: string, words: HighlightWord[]): string {
  const marks = (w: HighlightWord) => `${w.bold ? '**' : ''}${w.underline ? '__' : ''}${w.italic ? '*' : ''}`;
  const groups: { marks: string; text: string[] }[] = [];
  for (const word of words) {
    // The word as the note has it, so maths stays maths.
    const text = shown.slice(word.start, word.end);
    const last = groups[groups.length - 1];
    if (last && last.marks === marks(word)) last.text.push(text);
    else groups.push({ marks: marks(word), text: [text] });
  }
  const close = (m: string) => [...(m.match(/\*\*|__|\*/g) ?? [])].reverse().join('');
  return groups.map((g) => `${g.marks}${g.text.join(' ')}${close(g.marks)}`).join(' ');
}

/** The picked words as lines of the note: bullets, numbered points, headings and paragraphs kept. */
function sourceLines(note: Note, selection: ReaderSelection): CardLine[] | null {
  const located = locateSelection(note, selection);
  if (!located) return null;
  const shown = located.part.text.slice(located.part.from);
  const from = located.words[0].start;
  const to = located.words[located.words.length - 1].start;
  const out: CardLine[] = [];
  for (const line of highlightLines(shown)) {
    if (line.kind === 'blank') {
      if (out.length > 0 && out[out.length - 1].kind !== 'blank') out.push({ kind: 'blank', text: '' });
      continue;
    }
    const words = line.words.filter((w) => w.start >= from && w.start <= to);
    if (words.length === 0) continue;
    if (line.kind === 'heading') {
      out.push({ kind: 'heading', text: words.map((w) => shown.slice(w.start, w.end)).join(' ') });
    } else {
      const kind = line.kind === 'row' ? 'text' : line.kind;
      out.push({ kind, marker: line.marker, text: styledWords(shown, words) });
    }
  }
  while (out.length > 0 && out[out.length - 1].kind === 'blank') out.pop();
  return out;
}

/** Picked text the note doesn't have (or with no note): its lines, tidied. */
const plainLines = (text: string): CardLine[] =>
  formatPickedText(text)
    .split('\n')
    .map((line) => (line === '' ? { kind: 'blank', text: '' } : { kind: 'text', text: line }));

function lineText(line: CardLine): string {
  if (line.kind === 'heading') return `**${line.text}**`;
  if (line.kind === 'bullet') return `- ${line.text}`;
  if (line.kind === 'number') return `${line.marker ?? '1.'} ${line.text}`;
  return line.text;
}

const TERM = /^([^:–—]{2,80}?)\s*(?::|\s[–—]\s)\s*(.*)$/;

/**
 * A first draft of a card from picked text, keeping the note's bullets, numbered points, bold,
 * italic and underline. A heading over the rest is the question; so is "Term:" in "Term: meaning";
 * else the section's title is the question and the text the answer.
 */
export function cardFromSelection(selection: ReaderSelection, note?: Note): { front: string; back: string } {
  let lines = (note && sourceLines(note, selection)) || plainLines(selection.text);
  // Points the note ran together in one paragraph, each on a line of its own.
  lines = lines.flatMap((line) =>
    line.kind === 'text' && line.text ? formatPickedText(line.text).split('\n').map((text) => ({ ...line, text })) : [line],
  );
  if (lines.length === 0) return { front: selection.section ?? '', back: formatPickedText(selection.text) };
  const back = (from: CardLine[]) => from.map(lineText).join('\n').trim();
  const [first, ...rest] = lines;

  if (first.kind === 'heading' && rest.some((l) => l.kind !== 'blank')) return { front: first.text, back: back(rest) };

  // One point picked: just its text, without the bullet or number.
  const single = lines.length === 1;
  const firstText = single ? first.text : first.kind === 'text' && !STARTS_WITH_MARKER.test(first.text) ? first.text : null;
  const split = firstText === null ? null : TERM.exec(firstText);
  if (split) {
    // "**Speed**: …" → "Speed"; marks around the term alone aren't needed on the question.
    const term = split[1].trim().replace(/^(\*\*|__|\*)(.+)\1$/, '$2');
    // A mark opened before the colon and closed after it ("**Speed: fast**") can't be split.
    const balanced = (s: string) => (s.match(/\*\*/g)?.length ?? 0) % 2 === 0;
    const answer = [split[2], ...rest.map(lineText)].join('\n').trim();
    if (answer.length >= 2 && balanced(split[1]) && term.length >= 2) return { front: term, back: answer };
  }
  return { front: selection.section ?? '', back: single ? first.text : back(lines) };
}

/** The most words picked that make a blank to fill in; more is something to explain in words. */
const MAX_BLANK_WORDS = 6;

/** Text as a question shows it: without formatting marks, place marks, links' addresses or a line's own start ("- ", "2. ", "## "). */
function plainSentence(text: string): string {
  return withLinksAsWords(text)
    .replace(MARK_TOKEN, '')
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\(?\d{1,2}[.)]\s+)/gm, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|==|~~/g, '')
    .replace(/(^|[\s(])([*_])(\S(?:[^*_\n]*\S)?)\2(?=[\s.,;:!?)]|$)/g, '$1$3')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Where the sentence around [start, end) begins and ends: at a line's edge, or after ". " "! " "? ". */
function sentenceAround(text: string, start: number, end: number): { from: number; to: number } {
  let from = 0;
  for (let i = start - 1; i >= 0; i--) {
    if (text[i] === '\n' || (/[.!?]/.test(text[i]) && /\s/.test(text[i + 1] ?? ''))) {
      from = i + 1;
      break;
    }
  }
  let to = text.length;
  for (let i = end; i < text.length; i++) {
    if (text[i] === '\n') {
      to = i;
      break;
    }
    if (/[.!?]/.test(text[i]) && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
      to = i + 1;
      break;
    }
  }
  return { from, to };
}

/**
 * A question made from text picked in the reader: a few words become the blank in their sentence
 * ("The heart pumps ____ around the body", answer "blood"); more than that becomes a written
 * question, the way a flashcard would be made from it (cardFromSelection). When the words can't be
 * found in the note, the blank's answer is filled in and the sentence is left to write.
 */
export function questionFromSelection(selection: ReaderSelection, note: Note, id: string): QuizQuestion {
  const picked = plainSentence(selection.text);
  const many = picked.split(/\s+/).filter(Boolean).length > MAX_BLANK_WORDS || /\n\s*\S/.test(selection.text.trim());
  if (many) {
    const card = cardFromSelection(selection, note);
    return { id, type: 'short_answer', question: card.front, answer: card.back, keyPoints: [], explanation: '' };
  }
  const span = selectionSpan(note, selection);
  if (!span) return { id, type: 'fill_blank', question: '', answer: picked, accept: [], explanation: '' };
  const { shown, start, end } = span;
  const { from, to } = sentenceAround(shown, start, end);
  const before = plainSentence(shown.slice(from, start));
  const after = plainSentence(shown.slice(end, to));
  const question = `${before} ${BLANK} ${after}`.replace(/\s+([.,;:!?)])/g, '$1').replace(/\(\s+/g, '(').trim();
  return { id, type: 'fill_blank', question, answer: plainSentence(shown.slice(start, end)) || picked, accept: [], explanation: '' };
}
