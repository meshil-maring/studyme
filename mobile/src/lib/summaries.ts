// The smart summarizer's choices, and how a folder's notes become one text to summarise (a
// chapter or notebook summary). The AI side is the server's `summarize` action.
import type { IconName } from '@/components/ui';
import type { Note } from '@/data/types';
import type { SummaryFormat, SummaryLength } from '@/services/ai-api';

import { noteForAi } from './ai';

export const SUMMARY_FORMATS: { format: SummaryFormat; label: string; hint: string; icon: IconName }[] = [
  { format: 'quick', label: 'Quick summary', hint: 'The main ideas in a few lines', icon: 'flash-outline' },
  { format: 'detailed', label: 'Detailed summary', hint: 'Concise notes that keep every main idea', icon: 'reader-outline' },
  { format: 'exam', label: 'Exam preparation', hint: 'Key concepts, likely questions with model answers', icon: 'school-outline' },
  { format: 'key_points', label: 'Key points', hint: 'Short bullet points, one idea each', icon: 'list-outline' },
  { format: 'definitions', label: 'Definitions', hint: 'Important terms and what they mean', icon: 'book-outline' },
  { format: 'last_minute', label: 'Last-minute revision', hint: 'The must-knows, to read before the exam', icon: 'timer-outline' },
];

export const SUMMARY_LENGTHS: { length: SummaryLength; label: string }[] = [
  { length: 'short', label: 'Short' },
  { length: 'medium', label: 'Medium' },
  { length: 'long', label: 'Long' },
];

export const formatLabel = (format: SummaryFormat) => SUMMARY_FORMATS.find((f) => f.format === format)?.label ?? 'Summary';

/** The title of a saved summary, e.g. "Photosynthesis: Exam preparation". */
export const summaryTitle = (sourceTitle: string, format: SummaryFormat) => `${sourceTitle.trim() || 'Untitled'}: ${formatLabel(format)}`;

/** Most text sent for a folder (the server reads up to 100,000 characters). */
export const FOLDER_SOURCE_CHARS = 90_000;

export type FolderSource = {
  /** The notes, each under its title as a "# " heading. */
  text: string;
  /** How many notes are in the text, and how many have text at all. */
  included: number;
  total: number;
};

/**
 * A folder's notes as one text, oldest first (the order they were written in, usually the order of
 * the chapter), until FOLDER_SOURCE_CHARS. Notes without text (handwritten) are left out.
 */
export function folderSource(notes: Note[], max = FOLDER_SOURCE_CHARS): FolderSource {
  const withText = [...notes]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((note) => ({ note, text: noteForAi(note) }))
    .filter((n) => n.text.length > 0);
  const parts: string[] = [];
  let size = 0;
  for (const { note, text } of withText) {
    const part = `# ${note.title.trim() || 'Untitled'}\n\n${text}`;
    if (size + part.length > max) {
      // The first note alone may be too long: send as much of it as fits.
      if (parts.length === 0) parts.push(part.slice(0, max));
      break;
    }
    parts.push(part);
    size += part.length + 2;
  }
  return { text: parts.join('\n\n'), included: parts.length, total: withText.length };
}
