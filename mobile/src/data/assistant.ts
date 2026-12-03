import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import type { ChatBasis } from '@/services/ai-api';

// Conversations with the study assistant (table ai_chats, db.ts v21), kept on the device and
// synced like everything else. A chat's messages are one JSON list, so it syncs as one row.

/** What a chat is about: all the student's notes, one folder (with its folders), one note, a learning path, or none. */
export type ChatScope =
  | { kind: 'all' }
  | { kind: 'none' }
  | { kind: 'folder'; id: string; name: string }
  | { kind: 'note'; id: string; title: string }
  // A learning path: its lessons are the notes, and the assistant knows where the student is in it.
  // `nodeId` is the topic the chat was started from, if any.
  | { kind: 'path'; id: string; title: string; nodeId?: string | null };

/** A note an answer used, to open from the answer. */
export type ChatSource = { noteId: string; title: string };

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  /** Answers: the notes they used. */
  sources?: ChatSource[];
  /** Answers: where they came from. */
  basis?: ChatBasis;
};

export type Chat = {
  id: string;
  title: string;
  scope: ChatScope;
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
};

type ChatRow = {
  id: string;
  title: string;
  scope: string;
  messages: string;
  created_at: string;
  updated_at: string;
};

/** Most messages kept in one chat; the oldest go first (the assistant only reads the latest anyway). */
export const MAX_CHAT_MESSAGES = 200;

function parse<T>(text: string, fallback: T): T {
  try {
    return (JSON.parse(text) as T) ?? fallback;
  } catch {
    return fallback;
  }
}

function readScope(text: string): ChatScope {
  const scope = parse<Partial<ChatScope> & Record<string, unknown>>(text, { kind: 'all' });
  if (scope.kind === 'folder' && typeof scope.id === 'string') return { kind: 'folder', id: scope.id, name: String(scope.name ?? '') };
  if (scope.kind === 'note' && typeof scope.id === 'string') return { kind: 'note', id: scope.id, title: String(scope.title ?? '') };
  if (scope.kind === 'path' && typeof scope.id === 'string') {
    return { kind: 'path', id: scope.id, title: String(scope.title ?? ''), nodeId: typeof scope.nodeId === 'string' ? scope.nodeId : null };
  }
  if (scope.kind === 'none') return { kind: 'none' };
  return { kind: 'all' };
}

function readMessages(text: string): ChatMessage[] {
  const list = parse<unknown>(text, []);
  if (!Array.isArray(list)) return [];
  return list.filter(
    (m): m is ChatMessage =>
      typeof m === 'object' && m !== null && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string',
  );
}

function toChat(row: ChatRow): Chat {
  return {
    id: row.id,
    title: row.title,
    scope: readScope(row.scope),
    messages: readMessages(row.messages),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The student's chats, most recent first. */
export async function listChats(db: SQLiteDatabase): Promise<Chat[]> {
  const rows = await db.getAllAsync<ChatRow>('SELECT * FROM ai_chats WHERE deleted_at IS NULL ORDER BY updated_at DESC');
  return rows.map(toChat);
}

export async function getChat(db: SQLiteDatabase, id: string): Promise<Chat | null> {
  const row = await db.getFirstAsync<ChatRow>('SELECT * FROM ai_chats WHERE id = ? AND deleted_at IS NULL', id);
  return row ? toChat(row) : null;
}

/** Starts a chat about `scope`; returns its id. */
export async function createChat(db: SQLiteDatabase, scope: ChatScope, title = ''): Promise<string> {
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.runAsync(
    'INSERT INTO ai_chats (id, title, scope, messages, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    id,
    title.trim().slice(0, 200),
    JSON.stringify(scope),
    '[]',
    now,
    now,
  );
  return id;
}

/** Saves a chat's messages (keeping the latest MAX_CHAT_MESSAGES), and its title if given. */
export async function saveChatMessages(db: SQLiteDatabase, id: string, messages: ChatMessage[], title?: string): Promise<void> {
  const kept = messages.slice(-MAX_CHAT_MESSAGES);
  const now = new Date().toISOString();
  if (title !== undefined) {
    await db.runAsync(
      'UPDATE ai_chats SET messages = ?, title = ?, updated_at = ? WHERE id = ?',
      JSON.stringify(kept),
      title.trim().slice(0, 200),
      now,
      id,
    );
  } else {
    await db.runAsync('UPDATE ai_chats SET messages = ?, updated_at = ? WHERE id = ?', JSON.stringify(kept), now, id);
  }
}

/** Changes what a chat is about; its messages stay. */
export async function setChatScope(db: SQLiteDatabase, id: string, scope: ChatScope): Promise<void> {
  await db.runAsync('UPDATE ai_chats SET scope = ?, updated_at = ? WHERE id = ?', JSON.stringify(scope), new Date().toISOString(), id);
}

export async function deleteChat(db: SQLiteDatabase, id: string): Promise<void> {
  const now = new Date().toISOString();
  await db.runAsync('UPDATE ai_chats SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, id);
}

export const newMessageId = () => randomUUID();
