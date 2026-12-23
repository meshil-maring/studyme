// Checklists in a note: "- [ ] to do" and "- [x] done" lines (see rich-text.ts). The student ticks
// an item by tapping its box where the note is read; here the item is found again in the note's own
// text, to tick it there.
import type { Note } from '@/data/types';
import { textChecks, toggleCheckLine } from '@/lib/rich-text';
import { noteParts, withPart } from '@/lib/selection';

/**
 * A text with one of its checklist items ticked (or unticked): item `index` of `within`, a piece of
 * the text a reader drew on its own (a section, the words under a heading), or with `within` null,
 * item `index` of the whole text. Null when the item isn't there.
 */
export function toggleCheckInText(text: string, index: number, within: string | null = null): string | null {
  if (within === null) {
    const check = textChecks(text)[index];
    return check ? toggleCheckLine(text, check.line) : null;
  }
  const check = textChecks(within)[index];
  if (!check) return null;
  // The piece is part of the text as it is written; the same words twice would be the same items.
  for (let at = text.indexOf(within); at !== -1; at = text.indexOf(within, at + 1)) {
    const before = text.slice(0, at).split('\n').length - 1;
    const next = toggleCheckLine(text, before + check.line);
    if (next !== null) return next;
  }
  return null;
}

/**
 * The note with one of its checklist items ticked (or unticked), as toggleCheckInText finds it: in
 * `within` (a text the reader drew, from any part of the note: the text, a Cornell row's notes, the
 * summary), or with `within` null, item `index` counted over the whole note in reading order. Null
 * when it can't be found.
 */
export function toggleNoteCheck(note: Note, index: number, within: string | null = null): Note | null {
  let left = index;
  for (const part of noteParts(note)) {
    const shown = part.text.slice(part.from);
    if (within === null) {
      const count = textChecks(shown).length;
      if (left >= count) {
        left -= count;
        continue;
      }
    } else if (!shown.includes(within)) {
      continue;
    }
    const next = toggleCheckInText(shown, within === null ? left : index, within);
    if (next !== null) return withPart(note, part.key, part.text.slice(0, part.from) + next);
    if (within === null) return null;
  }
  return null;
}
