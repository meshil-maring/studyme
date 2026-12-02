// Helpers for the AI assistant inside the app (services/ai-api.ts) that don't touch the screen.
import type { IconName } from '@/components/ui';
import type { Note } from '@/data/types';
import type { EnhanceMode, NoteLength } from '@/services/ai-api';

/** Saved as the author of notes and tabs the assistant writes ("Written with StudyMeAI AI"). */
export const AI_AUTHOR = 'StudyMeAI AI';

/** The note's words for the AI to read; '' for a handwritten note (a drawing has none). */
export function noteForAi(note: Pick<Note, 'style' | 'body' | 'rows' | 'summary'>): string {
  if (note.style === 'handwritten') return '';
  if (note.style === 'cornell') {
    const rows = note.rows
      .filter((r) => r.cue.trim() || r.notes.trim())
      .map((r) => (r.cue.trim() ? `## ${r.cue.trim()}\n${r.notes.trim()}` : r.notes.trim()));
    const summary = note.summary.trim() ? [`## Summary\n${note.summary.trim()}`] : [];
    return [...rows, ...summary].join('\n\n').trim();
  }
  return note.body.trim();
}

export const ENHANCE_OPTIONS: { mode: EnhanceMode; label: string; hint: string; icon: IconName }[] = [
  { mode: 'improve', label: 'Improve', hint: 'Clearer, better organised', icon: 'sparkles-outline' },
  { mode: 'simplify', label: 'Simplify', hint: 'Easier words', icon: 'happy-outline' },
  { mode: 'expand', label: 'Expand', hint: 'More detail and explanation', icon: 'expand-outline' },
  { mode: 'shorten', label: 'Shorten', hint: 'Only what matters for exams', icon: 'contract-outline' },
  { mode: 'fix', label: 'Fix mistakes', hint: 'Facts, spelling, grammar', icon: 'checkmark-done-outline' },
  { mode: 'examples', label: 'Add examples', hint: 'Real-life and worked', icon: 'bulb-outline' },
  { mode: 'custom', label: 'Your own', hint: 'Say what to change', icon: 'chatbox-ellipses-outline' },
];

export const NOTE_LENGTHS: { length: NoteLength; label: string }[] = [
  { length: 'short', label: 'Short' },
  { length: 'medium', label: 'Medium' },
  { length: 'detailed', label: 'Detailed' },
];

export const CARD_COUNTS = [5, 10, 15, 20, 30];
