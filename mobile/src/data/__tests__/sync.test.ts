import type { SQLiteDatabase } from 'expo-sqlite';

import { listActivity, recordReview, recordStudyTime } from '@/data/activity';
import { addAttachment, deleteAttachment, listAttachmentsForCards } from '@/data/attachments';
import { loadStudyData } from '@/data/analytics';
import { catchUp, startPath } from '@/data/path-calendar';

import { createCard, deleteCard, listCards, setFavorite, updateCard } from '@/data/cards';
import { createDeck, deleteDeck, getDeck, listDecks, updateDeck } from '@/data/decks';
import { createFolder } from '@/data/folders';
import { getNotePage, listNotePages, saveNotePage } from '@/data/note-pages';
import { createNoteTab, listNoteTabs } from '@/data/note-tabs';
import { addNoteAttachment, createNote, deleteNote, getNote, listNoteAttachments, updateNote } from '@/data/notes';
import { addExercises, addNodes, addSessions, createPath, deletePath, finishSession, getPath, listExerciseAttempts, listNodes, listPaths, listSessions, saveExerciseAttempt, setNodeState } from '@/data/paths';
import { createQuiz, listQuizzes } from '@/data/quizzes';
import { createChat, listChats } from '@/data/assistant';
import { emptyInk } from '@/lib/ink';
import {
  clearAccountData,
  countPendingChanges,
  FileUploadError,
  getLastSyncedAt,
  runSync,
  type FileTransport,
  type SyncChange,
  type SyncRequest,
  type SyncResponse,
} from '@/data/sync';
import { migrateDbIfNeeded } from '@/data/db';
import { createTag, listTagsForNotes, setNoteTags } from '@/data/tags';
import { deleteForever, listTrash, restoreFromTrash } from '@/data/trash';
import { createTestDb } from '@/test-utils/test-db';

/**
 * An in-memory stand-in for the server's /api/sync, with the same rules: rows come back in
 * the order they last changed, at most `pageSize` at a time.
 */
function fakeServer(pageSize = Infinity) {
  let rev = 0;
  const rows = new Map<string, SyncChange & { rev: number }>();
  const requests: SyncRequest[] = [];

  async function sync(request: SyncRequest): Promise<SyncResponse> {
    requests.push(request);
    const rejected: string[] = [];
    for (const c of request.changes) {
      const key = `${c.table}/${c.id}`;
      const existing = rows.get(key);
      if (existing && existing.modifiedAt > c.modifiedAt) {
        rejected.push(key);
        continue;
      }
      rows.set(key, { ...c, rev: ++rev });
    }
    const newer = [...rows.values()].filter((r) => r.rev > request.cursor).sort((a, b) => a.rev - b.rev);
    const changed = newer.slice(0, pageSize);
    const more = newer.length > changed.length;
    const cursor = changed.length > 0 ? changed[changed.length - 1].rev : request.cursor;
    const changes = changed.map(({ rev: _rev, ...c }) => c);
    for (const key of rejected) {
      if (!changed.some((c) => `${c.table}/${c.id}` === key)) {
        const { rev: _rev, ...c } = rows.get(key)!;
        changes.push(c);
      }
    }
    return { cursor: more ? cursor : rev, changes, more };
  }
  return { sync, rows, requests };
}

let phone: SQLiteDatabase;
let tablet: SQLiteDatabase;
let server: ReturnType<typeof fakeServer>;

beforeEach(async () => {
  phone = await createTestDb();
  tablet = await createTestDb();
  server = fakeServer();
});

describe('sync', () => {
  it('reports a change only when it saved something new', async () => {
    await createDeck(phone, { name: 'Physics' });
    await runSync(phone, 'user-1', server.sync);

    const idle = jest.fn();
    await runSync(phone, 'user-1', server.sync, undefined, idle);
    expect(idle).not.toHaveBeenCalled();

    const arrived = jest.fn();
    await runSync(tablet, 'user-1', server.sync, undefined, arrived);
    expect(arrived).toHaveBeenCalled();
  });

  it('shares study history, adding up the same day on two devices', async () => {
    const monday = new Date(2026, 10, 23, 9, 0);
    const tuesday = new Date(2026, 10, 24, 9, 0);
    await recordReview(phone, monday); // as a guest, before signing in
    await runSync(phone, 'user-1', server.sync);
    await recordReview(tablet, tuesday);
    await recordStudyTime(tablet, 60, tuesday);
    await recordReview(phone, tuesday);
    await runSync(tablet, 'user-1', server.sync);
    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync);

    const both = [
      { day: '2026-11-23', cards: 1, seconds: 0 },
      { day: '2026-11-24', cards: 2, seconds: 60 },
    ];
    expect(await listActivity(phone)).toEqual(both);
    expect(await listActivity(tablet)).toEqual(both);

    // Signing out and back in on the same day keeps what was counted before.
    await clearAccountData(phone);
    await recordReview(phone, tuesday);
    await runSync(phone, 'user-1', server.sync);
    expect((await listActivity(phone)).at(-1)).toEqual({ day: '2026-11-24', cards: 3, seconds: 60 });
  });

  it('notes local changes in the outbox', async () => {
    const deckId = await createDeck(phone, { name: 'Physics' });
    await createCard(phone, deckId, { front: 'F', back: 'B' });
    expect(await countPendingChanges(phone)).toBe(2);
  });

  it("moves guest data into the account and onto the user's other devices", async () => {
    const deckId = await createDeck(phone, { name: 'Physics' });
    const cardId = await createCard(phone, deckId, { front: 'Speed of light?', back: '3×10⁸ m/s' });
    await setFavorite(phone, cardId, true);
    const folderId = await createFolder(phone, { name: 'Class 10', parentId: null });
    const noteId = await createNote(phone, folderId, { title: 'Motion', style: 'plain', body: 'v = d / t' });
    const tagId = await createTag(phone, { name: 'Exam' });
    await setNoteTags(phone, noteId, [tagId]);

    const first = await runSync(phone, 'user-1', server.sync);
    expect(first.sent).toBe(6);
    expect(await countPendingChanges(phone)).toBe(0);
    expect(await getLastSyncedAt(phone)).not.toBeNull();

    await runSync(tablet, 'user-1', server.sync);
    expect((await listDecks(tablet)).map((d) => d.name)).toEqual(['Physics']);
    const [card] = await listCards(tablet, deckId);
    expect(card.front).toBe('Speed of light?');
    expect(card.favoritedAt).not.toBeNull();
    expect((await getNote(tablet, noteId))?.body).toBe('v = d / t');
    expect((await listTagsForNotes(tablet, [noteId])).get(noteId)?.map((t) => t.name)).toEqual(['Exam']);
    // Rows saved from the server are not sent back.
    expect(await countPendingChanges(tablet)).toBe(0);
  });

  it('sends only what changed since the last sync', async () => {
    const deckId = await createDeck(phone, { name: 'Physics' });
    await runSync(phone, 'user-1', server.sync);
    await updateDeck(phone, deckId, { name: 'Physics 2' });

    await runSync(phone, 'user-1', server.sync);
    const last = server.requests[server.requests.length - 1];
    expect(last.changes.map((c) => c.data.name)).toEqual(['Physics 2']);
    expect(last.cursor).toBeGreaterThan(0);
  });

  it('keeps the newest change when two devices edit the same card', async () => {
    const deckId = await createDeck(phone, { name: 'Physics' });
    const cardId = await createCard(phone, deckId, { front: 'Q', back: 'A' });
    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync);

    await updateCard(tablet, cardId, { front: 'Q', back: 'tablet answer' });
    await new Promise((r) => setTimeout(r, 5));
    await updateCard(phone, cardId, { front: 'Q', back: 'phone answer (newer)' });

    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync); // its older edit loses
    await runSync(phone, 'user-1', server.sync);

    expect((await listCards(tablet, deckId))[0].back).toBe('phone answer (newer)');
    expect((await listCards(phone, deckId))[0].back).toBe('phone answer (newer)');
  });

  it('does not overwrite a newer local change with an older server row', async () => {
    const deckId = await createDeck(phone, { name: 'Old' });
    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync);

    await updateDeck(tablet, deckId, { name: 'Tablet' });
    await runSync(tablet, 'user-1', server.sync);
    await new Promise((r) => setTimeout(r, 5));
    await updateDeck(phone, deckId, { name: 'Phone (newest)' });

    // The phone pulls the tablet's row but keeps its own newer edit, then sends it.
    await runSync(phone, 'user-1', server.sync);
    expect((await getDeck(phone, deckId))?.name).toBe('Phone (newest)');
    await runSync(tablet, 'user-1', server.sync);
    expect((await getDeck(tablet, deckId))?.name).toBe('Phone (newest)');
  });

  it('syncs deletes (soft deletes)', async () => {
    const deckId = await createDeck(phone, { name: 'Gone soon' });
    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync);
    await deleteDeck(phone, deckId);
    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync);
    expect(await listDecks(tablet)).toEqual([]);
  });

  it('brings notes with their tags, tabs and handwriting when a note changed after them, a page at a time', async () => {
    const noteId = await createNote(phone, null, { title: 'SIMD', style: 'plain', body: 'One instruction.' });
    const tagId = await createTag(phone, { name: 'Exam' });
    await setNoteTags(phone, noteId, [tagId]);
    await createNoteTab(phone, noteId, { kind: 'key_points', title: 'Key points', body: '- One' });
    const ink = { ...emptyInk(), strokes: [{ c: '#1f2933', w: 5, p: [1, 1, 9, 9] }] };
    await saveNotePage(phone, noteId, 's:processing~2', 'Processing:', [ink]);
    await runSync(phone, 'user-1', server.sync);
    // The note changes after its tag, tab and page: on the server it is now the newest row.
    await updateNote(phone, noteId, { title: 'SIMD', style: 'plain', body: 'One ==instruction==.' });
    await runSync(phone, 'user-1', server.sync);

    // A new device reads the account two rows at a time: the tag link, tab and page come before their note.
    const paged = fakeServer(2);
    for (const [key, row] of server.rows) paged.rows.set(key, row);
    await runSync(tablet, 'user-1', paged.sync);

    expect((await getNote(tablet, noteId))?.body).toBe('One ==instruction==.');
    expect((await listTagsForNotes(tablet, [noteId])).get(noteId)?.map((t) => t.name)).toEqual(['Exam']);
    expect((await listNoteTabs(tablet, noteId)).map((t) => t.title)).toEqual(['Key points']);
    expect(await getNotePage(tablet, noteId, 's:processing~2')).toEqual([ink]);
  });

  it('syncs tabs and handwriting both ways, and their deletes with the note', async () => {
    const noteId = await createNote(phone, null, { title: 'SIMD', style: 'plain', body: 'x' });
    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync);
    await createNoteTab(tablet, noteId, { kind: 'qa', title: 'Quiz', body: 'Q: A?\nA: B.' });
    await runSync(tablet, 'user-1', server.sync);
    await runSync(phone, 'user-1', server.sync);
    expect((await listNoteTabs(phone, noteId)).map((t) => t.body)).toEqual(['Q: A?\nA: B.']);

    await deleteNote(phone, noteId);
    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync);
    expect(await getNote(tablet, noteId)).toBeNull();
    expect(await listNoteTabs(tablet, noteId)).toEqual([]);
    expect(await listNotePages(tablet, noteId)).toEqual([]);
  });

  it('clears notes with tabs and handwriting on sign-out', async () => {
    const noteId = await createNote(phone, null, { title: 'SIMD', style: 'plain', body: 'x' });
    await createNoteTab(phone, noteId, { kind: 'key_points', title: 'Key points', body: '- One' });
    await saveNotePage(phone, noteId, 'h:intro', 'Intro', [{ ...emptyInk(), strokes: [{ c: '#000', w: 5, p: [1, 1, 2, 2] }] }]);
    await runSync(phone, 'user-1', server.sync);
    await clearAccountData(phone);
    expect(await getNote(phone, noteId)).toBeNull();
    expect(await listNoteTabs(phone, noteId)).toEqual([]);
    expect(await listNotePages(phone, noteId)).toEqual([]);
  });

  it('brings a learning path with its roadmap, calendar and attempts to another device, and its delete', async () => {
    const pathId = await createPath(phone, { title: 'JavaScript', goal: 'Web development' });
    // A topic synced before its module still lands; the tree is rebuilt when both are there.
    await addNodes(phone, pathId, [{ id: 'm', kind: 'module', title: 'Basics' }, { id: 't', parentId: 'm', kind: 'topic', title: 'Variables' }]);
    const [s] = await addSessions(phone, pathId, [{ nodeId: 't', kind: 'learn', day: '2026-12-04', startMinute: 1080, minutes: 30 }]);
    const [ex] = await addExercises(phone, pathId, 't', [{ kind: 'coding', title: 'Add', prompt: 'add(a, b)', language: 'javascript' }]);
    await saveExerciseAttempt(phone, { exerciseId: ex, submission: 'const add = (a, b) => a + b', result: { ran: true, testsRun: 2, testsPassed: 2 }, score: 1, passed: true });
    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync);

    expect(await getPath(tablet, pathId)).toMatchObject({ title: 'JavaScript', goal: 'Web development' });
    expect((await listNodes(tablet, pathId)).map((n) => n.id)).toEqual(['m', 't']);
    expect((await listExerciseAttempts(tablet, { pathId }))[0]).toMatchObject({ passed: true, result: { testsPassed: 2 } });

    // Progress on the tablet comes back to the phone.
    await setNodeState(tablet, 't', 'completed');
    await finishSession(tablet, s, 1200);
    await runSync(tablet, 'user-1', server.sync);
    await runSync(phone, 'user-1', server.sync);
    expect((await listNodes(phone, pathId)).find((n) => n.id === 't')).toMatchObject({ state: 'completed' });
    expect((await listSessions(phone, pathId))[0]).toMatchObject({ status: 'done', seconds: 1200 });

    await deletePath(phone, pathId);
    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync);
    expect(await listPaths(tablet)).toEqual([]);
    expect(await listNodes(tablet, pathId)).toEqual([]);
    expect(await listExerciseAttempts(tablet, { pathId })).toEqual([]);
  });

  it("takes no XP for a deleted path's sessions that another device planned before it heard of the delete", async () => {
    // Monday 5 January 2026, 5 pm; the path is studied Mondays, Wednesdays and Fridays, 6 to 9 pm.
    const availability = { days: [1, 3, 5], windows: [{ from: 18 * 60, to: 21 * 60 }], minutesPerDay: 90, breakMinutes: 10, maxSessionMinutes: 45 };
    const pathId = await createPath(phone, { title: 'Python', goal: 'Learn Python', availability });
    await addNodes(phone, pathId, [
      { id: 'a', kind: 'topic', title: 'Variables', estMinutes: 120 },
      { id: 'b', kind: 'topic', title: 'Loops', estMinutes: 120, prereqIds: ['a'] },
    ]);
    await startPath(phone, pathId, new Date(2026, 0, 5, 17, 0));
    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync);

    await deletePath(phone, pathId);
    await runSync(phone, 'user-1', server.sync);
    // The tablet opens before it syncs: Monday's sessions are marked missed and the rest planned again.
    await catchUp(tablet, new Date(2026, 0, 6, 9, 0));
    await runSync(tablet, 'user-1', server.sync);
    await runSync(phone, 'user-1', server.sync);
    await runSync(tablet, 'user-1', server.sync);

    for (const device of [phone, tablet]) {
      expect((await loadStudyData(device)).wins.filter((w) => w.kind === 'missed')).toEqual([]);
      expect(await listPaths(device)).toEqual([]);
    }
  });

  it("clears learning paths, quizzes and assistant chats on sign-out, so the next account doesn't get them", async () => {
    const pathId = await createPath(phone, { title: 'Python', goal: 'Learn Python' });
    await addNodes(phone, pathId, [{ kind: 'topic', title: 'Variables' }]);
    await createQuiz(phone, { title: 'Quiz', source: { kind: 'note', id: 'n', title: 'N' }, difficulty: 'easy', questions: [] });
    await createChat(phone, { kind: 'all' });
    await runSync(phone, 'user-1', server.sync);
    await clearAccountData(phone);
    expect(await listPaths(phone)).toEqual([]);
    expect(await listNodes(phone, pathId)).toEqual([]);
    expect(await listQuizzes(phone)).toEqual([]);
    expect(await listChats(phone)).toEqual([]);
  });

  it('clears account data on sign-out', async () => {
    await createDeck(phone, { name: 'Physics' });
    await runSync(phone, 'user-1', server.sync);
    await clearAccountData(phone);
    expect(await listDecks(phone)).toEqual([]);
    expect(await getLastSyncedAt(phone)).toBeNull();
    expect(await countPendingChanges(phone)).toBe(0);
  });

  it('leaves the outbox alone when the request fails', async () => {
    await createDeck(phone, { name: 'Physics' });
    await expect(
      runSync(phone, 'user-1', async () => {
        throw new Error('offline');
      }),
    ).rejects.toThrow('offline');
    expect(await countPendingChanges(phone)).toBe(1);
  });
});

/** An in-memory stand-in for the account's file storage. */
function fakeFiles(device: string, store = new Map<string, string>()) {
  const files: FileTransport & { failNext?: string } = {
    async upload(file) {
      if (files.failNext) {
        const message = files.failNext;
        files.failNext = undefined;
        throw new Error(message);
      }
      const key = `u/user-1/${file.id}`;
      store.set(key, `bytes of ${file.uri}`);
      return key;
    },
    async downloadUrls(keys) {
      return Object.fromEntries(keys.filter((k) => store.has(k)).map((k) => [k, `https://r2.test/${k}`]));
    },
    async download(url, file) {
      return `file:///${device}/${file.id}.bin`;
    },
  };
  return { files, store };
}

describe('attachment sync', () => {
  async function cardWithImage(db: SQLiteDatabase) {
    const deckId = await createDeck(db, { name: 'Biology' });
    const cardId = await createCard(db, deckId, { front: 'Cell?', back: 'Unit of life' });
    const attachmentId = await addAttachment(db, cardId, {
      side: 'front',
      kind: 'image',
      uri: 'file:///phone/cell.jpg',
      name: 'cell.jpg',
      mimeType: 'image/jpeg',
    });
    return { cardId, attachmentId };
  }

  it("uploads a file and downloads it onto the user's other device", async () => {
    const { cardId } = await cardWithImage(phone);
    const store = new Map<string, string>();
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone', store).files);

    // The device's own path never leaves it.
    const sent = [...server.rows.values()].find((r) => r.table === 'attachments')!;
    expect(sent.data.uri).toBeUndefined();
    expect(sent.data.remote_key).toMatch(/^u\/user-1\//);
    expect(store.size).toBe(1);

    await runSync(tablet, 'user-1', server.sync, fakeFiles('tablet', store).files);
    const [onTablet] = (await listAttachmentsForCards(tablet, [cardId])).get(cardId)!;
    expect(onTablet).toMatchObject({ name: 'cell.jpg', uri: expect.stringMatching(/^file:\/\/\/tablet\//) });

    // Downloading isn't a change to send back, and the phone keeps its own copy.
    expect(await countPendingChanges(tablet)).toBe(0);
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone', store).files);
    const [onPhone] = (await listAttachmentsForCards(phone, [cardId])).get(cardId)!;
    expect(onPhone.uri).toBe('file:///phone/cell.jpg');
  });

  it('hides an attachment until its file is on the device', async () => {
    const { cardId } = await cardWithImage(phone);
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone').files);
    // The tablet can't reach the file storage (an empty store has nothing to download).
    await runSync(tablet, 'user-1', server.sync, fakeFiles('tablet').files);
    expect((await listAttachmentsForCards(tablet, [cardId])).get(cardId)).toBeUndefined();
    expect((await listCards(tablet, (await listDecks(tablet))[0].id)).map((c) => c.front)).toEqual(['Cell?']);
  });

  it('saves the rest of the sync when a file fails to upload, and tries it again next time', async () => {
    await cardWithImage(phone);
    const { files } = fakeFiles('phone');
    files.failNext = 'Your storage is full.';
    await expect(runSync(phone, 'user-1', server.sync, files)).rejects.toThrow(FileUploadError);
    await expect(runSync(phone, 'user-1', server.sync, fakeFiles('phone').files)).resolves.toBeDefined();
    expect([...server.rows.values()].find((r) => r.table === 'attachments')!.data.remote_key).toBeTruthy();
  });

  it('counts files not uploaded yet as unsynced, so signing out warns first', async () => {
    await cardWithImage(phone);
    const { files } = fakeFiles('phone');
    files.failNext = 'offline';
    await runSync(phone, 'user-1', server.sync, files).catch(() => undefined);
    expect(await countPendingChanges(phone)).toBe(1);
  });

  it("keeps a card's attachments while it is in the bin, and deletes them with it for good", async () => {
    const { cardId, attachmentId } = await cardWithImage(phone);
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone').files);
    await deleteCard(phone, cardId);
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone').files);
    expect(server.rows.get(`attachments/${attachmentId}`)!.data.deleted_at).toBeNull();

    await deleteForever(phone, 'card', cardId);
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone').files);
    expect(server.rows.get(`attachments/${attachmentId}`)!.data.deleted_at).toBeTruthy();
  });

  it('restores on one device what was deleted on another', async () => {
    const { cardId } = await cardWithImage(phone);
    const { files, store } = fakeFiles('phone');
    await runSync(phone, 'user-1', server.sync, files);
    const deckId = (await listDecks(phone))[0].id;
    await deleteDeck(phone, deckId);
    await runSync(phone, 'user-1', server.sync, files);

    await runSync(tablet, 'user-1', server.sync, fakeFiles('tablet', store).files);
    expect(await listTrash(tablet)).toEqual([expect.objectContaining({ kind: 'deck', id: deckId, cardCount: 1 })]);
    await restoreFromTrash(tablet, 'deck', deckId);
    await runSync(tablet, 'user-1', server.sync, fakeFiles('tablet', store).files);
    expect((await listAttachmentsForCards(tablet, [cardId])).get(cardId)).toHaveLength(1);

    await runSync(phone, 'user-1', server.sync, files);
    expect((await listCards(phone, deckId)).map((c) => c.id)).toEqual([cardId]);
    expect(await listTrash(phone)).toEqual([]);
  });

  it('restores a note with its tabs and handwriting on another device', async () => {
    const noteId = await createNote(phone, null, { title: 'Waves', style: 'plain', body: 'x' });
    await createNoteTab(phone, noteId, { kind: 'key_points', title: 'Key points', body: '- One' });
    await saveNotePage(phone, noteId, 'h:intro', 'Intro', [{ v: 1, paper: 'lined', height: 1414, strokes: [{ c: '#1f2933', w: 5, p: [1, 2, 3, 4] }] }]);
    const sync = async () => {
      await runSync(phone, 'user-1', server.sync, fakeFiles('phone').files);
      await runSync(tablet, 'user-1', server.sync, fakeFiles('tablet').files);
    };
    await sync();
    await deleteNote(phone, noteId);
    await sync();
    expect((await listTrash(tablet)).map((i) => [i.kind, i.id])).toEqual([['note', noteId]]);

    await restoreFromTrash(tablet, 'note', noteId);
    await runSync(tablet, 'user-1', server.sync, fakeFiles('tablet').files);
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone').files);
    for (const db of [phone, tablet]) {
      expect((await listNoteTabs(db, noteId)).map((t) => t.title)).toEqual(['Key points']);
      expect(await listNotePages(db, noteId)).toHaveLength(1);
      expect(await listTrash(db)).toEqual([]);
    }
  });

  describe('a device updated later than the others (v30)', () => {
    /** The device's database as version 29 left it. */
    const beforeBin = (db: SQLiteDatabase) =>
      db.execAsync(`
        DROP TRIGGER cards_purge_attachments;
        ALTER TABLE cards DROP COLUMN purged_at;
        ALTER TABLE decks DROP COLUMN purged_at;
        ALTER TABLE note_tabs DROP COLUMN purged_at;
        ALTER TABLE notes DROP COLUMN study_marks;
        CREATE TRIGGER cards_delete_attachments AFTER UPDATE OF deleted_at ON cards
        WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
        BEGIN
          UPDATE attachments SET deleted_at = NEW.deleted_at WHERE card_id = NEW.id AND deleted_at IS NULL;
        END;
        PRAGMA user_version = 29;
      `);

    it('does not empty what was put in the bin on another device', async () => {
      const { files, store } = fakeFiles('phone');
      const old = await createTestDb();
      await beforeBin(old);
      // Made and deleted on the old version: gone, as it was then.
      const goneId = await createDeck(old, { name: 'Gone' });
      await deleteDeck(old, goneId);
      const { cardId } = await cardWithImage(old);
      const deckId = (await listDecks(old))[0].id;
      await runSync(old, 'user-1', server.sync, files);

      // Deleted on an updated device, and the old one hears of it.
      await runSync(tablet, 'user-1', server.sync, fakeFiles('tablet', store).files);
      await deleteDeck(tablet, deckId);
      await runSync(tablet, 'user-1', server.sync, fakeFiles('tablet', store).files);
      await runSync(old, 'user-1', server.sync, files);
      expect(await listDecks(old)).toEqual([]);

      // Now the old one updates. A new connection, as after a restart: sync keeps the columns it saw.
      await migrateDbIfNeeded(old);
      const updated = { ...old } as SQLiteDatabase;
      expect(await countPendingChanges(updated)).toBe(0); // it has nothing to tell the others
      await runSync(updated, 'user-1', server.sync, files);
      await runSync(tablet, 'user-1', server.sync, fakeFiles('tablet', store).files);
      expect((await listTrash(tablet)).map((i) => i.id)).toContain(deckId);
      expect((await listTrash(updated)).map((i) => i.id)).toEqual([deckId]);

      // Restored there, with its picture.
      await restoreFromTrash(updated, 'deck', deckId);
      await runSync(updated, 'user-1', server.sync, files);
      expect((await listAttachmentsForCards(updated, [cardId])).get(cardId)).toHaveLength(1);
      await runSync(tablet, 'user-1', server.sync, fakeFiles('tablet', store).files);
      expect((await listDecks(tablet)).map((d) => d.id)).toEqual([deckId]);
    });
  });

  it('syncs a deleted attachment', async () => {
    const { attachmentId } = await cardWithImage(phone);
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone').files);
    await deleteAttachment(phone, attachmentId);
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone').files);
    expect(server.rows.get(`attachments/${attachmentId}`)!.data.deleted_at).toBeTruthy();
  });

  it('syncs note attachments too', async () => {
    const folderId = await createFolder(phone, { name: 'Physics', parentId: null });
    const noteId = await createNote(phone, folderId, { title: 'Waves', style: 'plain', body: '' });
    await addNoteAttachment(phone, noteId, { kind: 'pdf', uri: 'file:///phone/waves.pdf', name: 'waves.pdf' });
    const store = new Map<string, string>();
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone', store).files);
    await runSync(tablet, 'user-1', server.sync, fakeFiles('tablet', store).files);
    expect((await listNoteAttachments(tablet, noteId)).map((a) => a.name)).toEqual(['waves.pdf']);
  });

  it('brings an image an AI app attached: loading at first, then shown with its caption', async () => {
    const noteId = await createNote(phone, null, { title: 'Intersections', style: 'plain', body: 'Where roads meet.' });
    const store = new Map<string, string>();
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone', store).files);

    // The server writes the row as backend/src/mcp/note-images.ts does (no uri: that is per device).
    const at = new Date(Date.now() + 1000).toISOString();
    server.rows.set('note_attachments/ai-1', {
      table: 'note_attachments',
      id: 'ai-1',
      modifiedAt: at,
      rev: 10_000,
      data: {
        id: 'ai-1',
        note_id: noteId,
        kind: 'image',
        name: 'crossroads.png',
        mime_type: 'image/png',
        created_at: at,
        deleted_at: null,
        remote_key: 'u/user-1/ai-1',
        caption: 'Figure 1: A crossroads',
        alt_text: 'Two roads crossing',
        position: 0,
      },
    });

    // The file isn't reachable yet (e.g. offline): the note lists it as downloading.
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone', store).files);
    expect(await listNoteAttachments(phone, noteId)).toMatchObject([{ id: 'ai-1', uri: '', caption: 'Figure 1: A crossroads' }]);
    expect(await countPendingChanges(phone)).toBe(0); // saving it is not a change to send back

    store.set('u/user-1/ai-1', 'png bytes');
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone', store).files);
    expect(await listNoteAttachments(phone, noteId)).toMatchObject([
      { uri: 'file:///phone/ai-1.bin', caption: 'Figure 1: A crossroads', altText: 'Two roads crossing', position: 0 },
    ]);
  });

  it('syncs a changed caption', async () => {
    const noteId = await createNote(phone, null, { title: 'Signals', style: 'plain', body: 'x' });
    const id = await addNoteAttachment(phone, noteId, { kind: 'image', uri: 'file:///phone/s.png', name: 's.png' });
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone').files);
    await phone.runAsync("UPDATE note_attachments SET caption = 'Signal phases' WHERE id = ?", id);
    expect(await countPendingChanges(phone)).toBe(1);
    await runSync(phone, 'user-1', server.sync, fakeFiles('phone').files);
    expect(server.rows.get(`note_attachments/${id}`)!.data.caption).toBe('Signal phases');
  });

  it('hands back the files to delete on sign-out', async () => {
    await cardWithImage(phone);
    expect(await clearAccountData(phone)).toEqual(['file:///phone/cell.jpg']);
  });
});
