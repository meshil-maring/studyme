import type { SQLiteDatabase } from 'expo-sqlite';

import { createChat, deleteChat, getChat, listChats, MAX_CHAT_MESSAGES, saveChatMessages, setChatScope, type ChatMessage } from '@/data/assistant';
import { createFolder } from '@/data/folders';
import { createNote, listNotesInside } from '@/data/notes';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

const message = (role: 'user' | 'assistant', content: string): ChatMessage => ({
  id: content,
  role,
  content,
  createdAt: '2026-12-02T00:00:00.000Z',
});

describe('study assistant chats', () => {
  it('saves a chat with its scope and messages, lists it, and deletes it', async () => {
    const id = await createChat(db, { kind: 'note', id: 'n1', title: 'Speedup' }, 'What is speedup?');
    const answer = { ...message('assistant', 'T1 / Tp'), sources: [{ noteId: 'n1', title: 'Speedup' }], basis: 'notes' as const };
    await saveChatMessages(db, id, [message('user', 'What is speedup?'), answer]);

    expect(await getChat(db, id)).toMatchObject({
      title: 'What is speedup?',
      scope: { kind: 'note', id: 'n1', title: 'Speedup' },
      messages: [{ role: 'user', content: 'What is speedup?' }, answer],
    });

    await setChatScope(db, id, { kind: 'all' });
    expect((await listChats(db)).map((c) => c.scope)).toEqual([{ kind: 'all' }]);

    await deleteChat(db, id);
    expect(await listChats(db)).toEqual([]);
    expect(await getChat(db, id)).toBeNull();
  });

  it('keeps only the latest messages', async () => {
    const id = await createChat(db, { kind: 'all' });
    const many = Array.from({ length: MAX_CHAT_MESSAGES + 5 }, (_, i) => message('user', `m${i}`));
    await saveChatMessages(db, id, many);
    const kept = (await getChat(db, id))!.messages;
    expect(kept).toHaveLength(MAX_CHAT_MESSAGES);
    expect(kept[0].content).toBe('m5');
  });

  it('is queued for sync', async () => {
    const id = await createChat(db, { kind: 'none' });
    const queued = await db.getAllAsync<{ row_id: string }>("SELECT row_id FROM sync_outbox WHERE table_name = 'ai_chats'");
    expect(queued.map((r) => r.row_id)).toEqual([id]);
  });

  it('reads a broken row safely', async () => {
    const id = await createChat(db, { kind: 'all' });
    await db.runAsync("UPDATE ai_chats SET scope = 'nope', messages = '{bad' WHERE id = ?", id);
    expect(await getChat(db, id)).toMatchObject({ scope: { kind: 'all' }, messages: [] });
  });
});

describe('listNotesInside', () => {
  it('lists the notes in a folder at any depth, or all notes', async () => {
    const top = await createFolder(db, { parentId: null, name: 'Science' });
    const inner = await createFolder(db, { name: 'Physics', parentId: top });
    await createNote(db, top, { title: 'In top', style: 'plain', body: 'a' });
    await createNote(db, inner, { title: 'In inner', style: 'plain', body: 'b' });
    await createNote(db, null, { title: 'Outside', style: 'plain', body: 'c' });
    expect((await listNotesInside(db, top)).map((n) => n.title).sort()).toEqual(['In inner', 'In top']);
    expect(await listNotesInside(db, null)).toHaveLength(3);
  });
});
