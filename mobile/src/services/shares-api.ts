import { readNotesFile, type NotesFile } from '@/lib/studyme-file';
import { API_URL } from '@/services/api';

// Links to notes (backend src/share/): anyone with a note's link can read it on a web page, with
// its tabs, and save a copy into StudyMeAI. The page always shows the note as it is in the
// student's account, so it follows their changes until they stop sharing it.

export type ShareLink = { token: string; url: string; createdAt: string };

/** The server doesn't have the note yet: it hasn't synced. */
export class NoteNotSyncedError extends Error {
  constructor() {
    super("This note isn't in your account yet. Check your connection, then try again.");
    this.name = 'NoteNotSyncedError';
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { authFetchOptions } = await import('@/services/auth-client');
  const { credentials, headers } = await authFetchOptions();
  const res = await fetch(`${API_URL}/api/shares${path}`, {
    ...init,
    credentials,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (res.status === 409 && body?.error === 'not_synced') throw new NoteNotSyncedError();
  if (!res.ok || !body) throw new Error(res.status === 401 ? 'Please sign in again.' : (body?.error ?? `The server said ${res.status}.`));
  return body;
}

/** The note's link, if it is shared. */
export const getShareLink = (noteId: string) =>
  call<{ link: ShareLink | null }>(`/${encodeURIComponent(noteId)}`).then((r) => r.link);

/** Shares the note: its link, made the first time. */
export const createShareLink = (noteId: string) =>
  call<{ link: ShareLink }>('', { method: 'POST', body: JSON.stringify({ noteId }) }).then((r) => r.link);

/** Stops sharing: the link no longer opens the note. */
export const stopShareLink = (noteId: string) =>
  call<{ stopped: boolean }>('/stop', { method: 'POST', body: JSON.stringify({ noteId }) });

export const shareLinkKey = (userId: string | null, noteId: string) => ['share-link', userId, noteId] as const;

/** A shared note's link code, from a link as it was sent (…/s/<code>, studyme://shared/<code>) or the code itself. */
export function shareTokenFrom(text: string): string | null {
  const value = text.trim();
  const inLink = /(?:\/s\/|shared\/)([A-Za-z0-9_-]{16,64})(?:[/?#]|$)/.exec(value);
  if (inLink) return inLink[1];
  return /^[A-Za-z0-9_-]{16,64}$/.test(value) ? value : null;
}

/** A shared note, in the StudyMe file's shape (its files as links to download). */
export async function fetchSharedNote(token: string): Promise<NotesFile> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/api/shared/${encodeURIComponent(token)}`);
  } catch {
    throw new Error("Couldn't reach StudyMeAI. Check your connection and try again.");
  }
  if (res.status === 404) throw new Error("This link doesn't open a note any more: it may have stopped being shared, or the note was deleted.");
  if (!res.ok) throw new Error(`The server said ${res.status}.`);
  return readNotesFile(await res.text());
}
