// The study assistant's study material: which of the student's notes go with a question.
// On the device, because the notes are here: for one note, all of it; for a folder or all notes,
// the notes that share the most words with the question (titles count most), within a size
// budget, so a big notebook doesn't make every question slow and expensive.
import type { ChatScope, ChatSource } from '@/data/assistant';
import type { Note } from '@/data/types';

import { noteForAi } from './ai';

/** Most text sent from one note the student picked (the server allows 100,000). */
export const ONE_NOTE_CHARS = 90_000;
/** Most text sent in all when the assistant picks from several notes. */
export const MANY_NOTES_CHARS = 40_000;
/** Most text sent from each of several notes. */
export const PER_NOTE_CHARS = 12_000;
/** Most notes sent with one question. */
export const MAX_NOTES = 12;

export type PickedSources = {
  /** For the server: short refs the answer cites. */
  sources: { ref: string; title: string; body: string }[];
  /** ref → the note it stands for. */
  notes: Map<string, ChatSource>;
};

// Words too common to say what a question is about.
const COMMON = new Set(
  (
    'the and for are but not you your with this that from what when where which who why how can could ' +
    'should would will does did was were has have had its into about than then them they their there these ' +
    'those also just like more most some such only very please tell explain give make show me my mine our ' +
    'any all one two get got use used using way much many each other here our out over under again'
  ).split(' '),
);

/** The words of a text that say what it is about: lower case, 3+ letters, not common words. */
export function keywords(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return [...new Set(words.filter((w) => !COMMON.has(w)))];
}

/** How well a note matches the words: a word in the title counts 5, each time in the text 1 (up to 5). */
export function matchScore(note: { title: string; text: string }, words: string[]): number {
  const title = note.title.toLowerCase();
  const text = note.text.toLowerCase();
  let score = 0;
  for (const word of words) {
    if (title.includes(word)) score += 5;
    let count = 0;
    for (let at = text.indexOf(word); at !== -1 && count < 5; at = text.indexOf(word, at + word.length)) count++;
    score += count;
  }
  return score;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n…` : text);

/**
 * The notes to send with a question. `question` is what to match (the new question, plus the one
 * before it so a follow-up like "give an example" keeps its subject). Notes with no text
 * (handwritten) are left out.
 */
export function pickSources(scope: ChatScope, notes: Note[], question: string): PickedSources {
  const withText = notes.map((note) => ({ note, text: noteForAi(note) })).filter((n) => n.text.length > 0);
  let chosen: { note: Note; text: string }[];
  if (scope.kind === 'none') {
    chosen = [];
  } else if (scope.kind === 'note') {
    chosen = withText.filter((n) => n.note.id === scope.id).map((n) => ({ ...n, text: cut(n.text, ONE_NOTE_CHARS) }));
  } else {
    const words = keywords(question);
    const scored = withText
      .map((n, order) => ({ ...n, order, score: matchScore({ title: n.note.title, text: n.text }, words) }))
      .sort((a, b) => b.score - a.score || a.order - b.order);
    // Notes that share words with the question; if none do, the most recently changed ones.
    const matching = scored.filter((n) => n.score > 0);
    const pool = matching.length > 0 ? matching : scored;
    chosen = [];
    let size = 0;
    for (const n of pool) {
      if (chosen.length >= MAX_NOTES) break;
      const text = cut(n.text, PER_NOTE_CHARS);
      if (size + text.length > MANY_NOTES_CHARS) {
        if (chosen.length === 0) chosen.push({ note: n.note, text: cut(n.text, MANY_NOTES_CHARS) });
        break;
      }
      chosen.push({ note: n.note, text });
      size += text.length;
    }
  }
  const sources = chosen.map((n, i) => ({ ref: `N${i + 1}`, title: n.note.title, body: n.text }));
  const map = new Map(chosen.map((n, i) => [`N${i + 1}`, { noteId: n.note.id, title: n.note.title || 'Untitled' }]));
  return { sources, notes: map };
}

/** What the chat is about, as the server's prompt says it ("they chose to ask about …"). */
export function scopeForPrompt(scope: ChatScope): string | undefined {
  if (scope.kind === 'folder') return `the folder "${scope.name}"`;
  if (scope.kind === 'note') return `the note "${scope.title}"`;
  if (scope.kind === 'all') return 'all their notes';
  if (scope.kind === 'path') return `the lessons of their learning path "${scope.title}"`;
  return undefined;
}

/** What the chat is about, for the screen. */
export function scopeLabel(scope: ChatScope): string {
  if (scope.kind === 'folder') return scope.name || 'A folder';
  if (scope.kind === 'note') return scope.title || 'A note';
  if (scope.kind === 'all') return 'All my notes';
  if (scope.kind === 'path') return scope.title || 'A learning path';
  return 'General (no notes)';
}

/** A chat's title from its first question: its first line, up to 60 characters. */
export function chatTitle(question: string): string {
  const line = question.trim().split('\n')[0].replace(/\s+/g, ' ');
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()}…` : line;
}

/** Ready-made first questions. */
export const ASSISTANT_STARTERS = [
  'Explain the main ideas simply',
  'Give me a real-world example',
  'What should I remember for the exam?',
  'Quiz me with 3 questions',
];
