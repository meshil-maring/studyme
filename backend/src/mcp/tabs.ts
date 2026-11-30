import { randomUUID } from 'node:crypto';

import type { Db } from '../db/client.ts';
import { liveRow, liveRows, save, ToolError, type NoteRow } from './store.ts';

// A note's extra tabs, next to its notes in the app: "Key points", "Questions & answers" (shown
// with the answers hidden until tapped, and made into flashcards in one go) or any other title.
// Each is its own synced row (note_tabs), so an AI app adding one never clashes with the user
// editing the note. A Q&A tab's text is "Q: …" / "A: …" lines (lib/note-tabs.ts in the app reads it).

export type TabKind = 'key_points' | 'qa' | 'custom';

export type NoteTabRow = {
  id: string;
  note_id: string;
  kind: TabKind;
  title: string;
  body: string;
  position: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type QuestionAnswer = { question: string; answer: string };

export const MAX_TABS_PER_NOTE = 10;

export const DEFAULT_TAB_TITLES: Record<Exclude<TabKind, 'custom'>, string> = {
  key_points: 'Key points',
  qa: 'Questions & answers',
};

/** Q&A as stored: "Q: …" then "A: …" (an answer may run over several lines), a blank line between. */
export function formatQuestions(items: QuestionAnswer[]): string {
  return items.map((qa) => `Q: ${qa.question.replace(/\s*\n\s*/g, ' ').trim()}\nA: ${qa.answer.trim()}`).join('\n\n');
}

/** The questions and answers in a Q&A tab's text. */
export function parseQuestions(body: string): QuestionAnswer[] {
  const out: QuestionAnswer[] = [];
  let current: QuestionAnswer | null = null;
  let inAnswer = false;
  for (const line of body.split('\n')) {
    const q = /^\s*Q:\s?(.*)$/.exec(line);
    const a = /^\s*A:\s?(.*)$/.exec(line);
    if (q) {
      if (current) out.push(current);
      current = { question: q[1].trim(), answer: '' };
      inAnswer = false;
    } else if (a && current && !inAnswer) {
      current.answer = a[1];
      inAnswer = true;
    } else if (current && inAnswer) {
      current.answer += `\n${line}`;
    } else if (current && line.trim()) {
      current.question += ` ${line.trim()}`;
    }
  }
  if (current) out.push(current);
  return out.map((qa) => ({ question: qa.question.trim(), answer: qa.answer.trim() })).filter((qa) => qa.question);
}

/** A tab as AI apps see it: Q&A as a list, the others as text. */
export function tabView(tab: NoteTabRow) {
  return {
    id: tab.id,
    kind: tab.kind,
    title: tab.title,
    ...(tab.kind === 'qa' ? { questions: parseQuestions(tab.body) } : { content: tab.body }),
    createdBy: tab.created_by,
  };
}

export async function noteTabs(db: Db, userId: string, noteId: string): Promise<NoteTabRow[]> {
  return (await liveRows<NoteTabRow>(db, userId, 'note_tabs'))
    .filter((t) => t.note_id === noteId)
    .sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at));
}

type TabText = { content?: string; questions?: QuestionAnswer[] };

function tabBody(kind: TabKind, text: TabText): string {
  if (kind === 'qa') {
    if (!text.questions?.length) throw new ToolError('A questions & answers tab needs `questions`.');
    return formatQuestions(text.questions);
  }
  if (!text.content?.trim()) throw new ToolError('This tab needs `content`.');
  return text.content.trim();
}

export async function addTab(
  db: Db,
  userId: string,
  input: { noteId: string; kind: TabKind; title?: string } & TabText,
  createdBy: string,
) {
  const note = await liveRow<NoteRow>(db, userId, 'notes', input.noteId);
  if (!note) throw new ToolError(`No note with id ${input.noteId}. Use list_notes to find notes.`);
  const existing = await noteTabs(db, userId, note.id);
  if (existing.length >= MAX_TABS_PER_NOTE) {
    throw new ToolError(`A note can have up to ${MAX_TABS_PER_NOTE} tabs. Update or delete one first.`);
  }
  const title = input.title?.trim() || (input.kind === 'custom' ? '' : DEFAULT_TAB_TITLES[input.kind]);
  if (!title) throw new ToolError('A custom tab needs a `title`, e.g. "Formulas".');
  const now = new Date().toISOString();
  const row: NoteTabRow = {
    id: randomUUID(),
    note_id: note.id,
    kind: input.kind,
    title,
    body: tabBody(input.kind, input),
    position: existing.reduce((max, t) => Math.max(max, t.position), -1) + 1,
    created_by: createdBy,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  await save(db, userId, [{ table: 'note_tabs', id: row.id, data: row }]);
  return { tabId: row.id, note: note.title, title: row.title };
}

export async function updateTab(db: Db, userId: string, tabId: string, change: { title?: string } & TabText) {
  const tab = await liveRow<NoteTabRow>(db, userId, 'note_tabs', tabId);
  if (!tab) throw new ToolError(`No tab with id ${tabId}. get_note lists a note's tabs.`);
  const hasText = tab.kind === 'qa' ? change.questions !== undefined : change.content !== undefined;
  const next: NoteTabRow = {
    ...tab,
    title: change.title?.trim() || tab.title,
    body: hasText ? tabBody(tab.kind, change) : tab.body,
    updated_at: new Date().toISOString(),
  };
  await save(db, userId, [{ table: 'note_tabs', id: tab.id, data: next }]);
  return { tabId: tab.id, title: next.title };
}

export async function deleteTabs(db: Db, userId: string, tabIds: string[]) {
  const all = await liveRows<NoteTabRow>(db, userId, 'note_tabs');
  const tabs = tabIds.map((id) => {
    const tab = all.find((t) => t.id === id);
    if (!tab) throw new ToolError(`No tab with id ${id}. get_note lists a note's tabs.`);
    return tab;
  });
  const now = new Date().toISOString();
  await save(
    db,
    userId,
    tabs.map((t) => ({ table: 'note_tabs' as const, id: t.id, data: { ...t, deleted_at: now, updated_at: now } })),
  );
  return { tabsDeleted: tabs.map((t) => t.title) };
}
