import type { ImportMode, PageReading, ReviewItem } from './modes.ts';
import { contentWords, DIAGRAM_MARK, guessesIn, numbersIn, unreadableCount, UNSURE } from './text.ts';

// Step 3: checks that need no AI, so they can't be talked out of anything. They compare what was
// read on each page with the note made from it, and look over the formulas. What they find is
// shown to the student next to the page before the note is saved, with the words the AI wasn't
// sure of ([[?…]]) and couldn't read ([?]), which the app finds in the text itself.

/** Most formula findings listed per page; a page of maths shouldn't bury the rest. */
const MAX_FORMULA_ITEMS = 5;

/** $$…$$, \[…\], \(…\) and $…$ (not \$ or $$), as the app reads them. */
const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$])\$(?!\$)((?:\\\$|[^$\n])+?)\$(?!\$)/g;

const snippet = (text: string) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 80 ? `${flat.slice(0, 77)}…` : flat;
};

function bracesBalance(formula: string): boolean {
  let depth = 0;
  for (let i = 0; i < formula.length; i++) {
    const ch = formula[i];
    if (ch === '\\') {
      i++; // \{ and \} are written braces
      continue;
    }
    if (ch === '{') depth++;
    if (ch === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

/** Formulas to check on a page: ones with a guess in them, and ones that look broken. */
export function formulaIssues(text: string, page: number): ReviewItem[] {
  const items: ReviewItem[] = [];
  const withoutMath = text.replace(new RegExp(MATH.source, 'g'), ' ');
  for (const m of text.matchAll(new RegExp(MATH.source, 'g'))) {
    const formula = m[1] ?? m[2] ?? m[3] ?? m[4] ?? '';
    if (new RegExp(UNSURE.source).test(formula) || formula.includes('[?]')) {
      items.push({ kind: 'formula', page, text: snippet(m[0]), message: 'A formula with a part the AI wasn\'t sure of: check it against the page.' });
    } else if (!bracesBalance(formula) || /\\frac\s*\{[^{}]*\}\s*(?:$|[^{\s])/.test(formula) || (formula.match(/\\left\b/g)?.length ?? 0) !== (formula.match(/\\right\b/g)?.length ?? 0)) {
      items.push({ kind: 'formula', page, text: snippet(m[0]), message: 'This formula looks incomplete: check it against the page.' });
    }
  }
  // A lone "$" left over: a formula that was never closed.
  if (/(?<![\\$])\$(?!\$)/.test(withoutMath)) {
    items.push({ kind: 'formula', page, message: 'A formula on this page isn\'t closed (a "$" is missing), so it may show wrongly.' });
  }
  return items.slice(0, MAX_FORMULA_ITEMS);
}

export type CheckedPage = {
  number: number;
  status: string;
  /** Set on a page that was read but kept as read (it could not be organised). */
  error: string | null;
  reading: PageReading | null;
  organized: string | null;
};

const withoutMarks = (text: string) => text.replace(new RegExp(DIAGRAM_MARK.source, 'gi'), ' ');

/** What the student should check on one page. */
export function pageChecks(page: CheckedPage, mode: ImportMode): ReviewItem[] {
  const n = page.number;
  const { reading } = page;
  if (page.status === 'failed' || !reading) {
    return [{ kind: 'missing', page: n, message: 'This page could not be read. Type it in from the page, or import it again.' }];
  }
  const items: ReviewItem[] = [];
  if (reading.blank) items.push({ kind: 'quality', page: n, message: 'This page looks blank.' });
  if (reading.quality === 'poor') {
    items.push({ kind: 'quality', page: n, message: 'The writing on this page was hard to read: check all of it against the page.' });
  }
  if (reading.cutOff) {
    items.push({ kind: 'missing', page: n, message: 'Some writing runs off the edge of the picture, so part of it may be missing.' });
  }
  for (const note of reading.notes) items.push({ kind: 'uncertain', page: n, message: note });
  if (page.error) items.push({ kind: 'changed', page: n, message: page.error });

  const note = page.organized ?? reading.text;
  if (mode !== 'exact' && page.organized !== null && !page.error) {
    // Guesses the note no longer marks: changed or dropped while organising.
    const kept = new Map<string, number>();
    for (const guess of guessesIn(note)) kept.set(guess, (kept.get(guess) ?? 0) + 1);
    for (const guess of new Set(guessesIn(reading.text))) {
      const wanted = guessesIn(reading.text).filter((g) => g === guess).length;
      if ((kept.get(guess) ?? 0) < wanted) {
        items.push({
          kind: 'missing',
          page: n,
          text: guess,
          message: `"${guess}", a word the AI wasn't sure of, isn't marked in the note any more: check that part of the page.`,
        });
      }
    }
    if (unreadableCount(note) < unreadableCount(reading.text)) {
      items.push({
        kind: 'missing',
        page: n,
        message: 'Some parts the AI couldn\'t read were left out when the note was organised: compare the note with the page.',
      });
    }
    const read = contentWords(withoutMarks(reading.text));
    if (read.size >= 20) {
      const written = contentWords(withoutMarks(note));
      let found = 0;
      for (const word of read) if (written.has(word)) found++;
      if (found / read.size < (mode === 'clean' ? 0.5 : 0.6)) {
        items.push({ kind: 'missing', page: n, message: 'Some of what is on this page may be missing from the note: compare it with the page.' });
      }
    }
    const readNumbers = numbersIn(withoutMarks(reading.text));
    const added = [...numbersIn(withoutMarks(note))].filter((x) => !readNumbers.has(x));
    if (added.length > 0) {
      items.push({
        kind: 'changed',
        page: n,
        text: added.slice(0, 6).join(', '),
        message: `The note has numbers that weren't read on the page (${added.slice(0, 6).join(', ')}): check them.`,
      });
    }
  }
  items.push(...formulaIssues(note, n));
  return items;
}
