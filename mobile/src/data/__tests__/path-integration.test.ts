import type { SQLiteDatabase } from 'expo-sqlite';

import { listActivity } from '@/data/activity';
import { createCard } from '@/data/cards';
import { deleteDeck, getDeck } from '@/data/decks';
import { pathDeck, recordPathStudy, topicCards } from '@/data/path-integration';
import { saveLesson } from '@/data/path-lessons';
import { addNodes, addSessions, createPath, getNode, getPath, listSessions } from '@/data/paths';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

async function setup() {
  const pathId = await createPath(db, { title: 'Python', goal: 'Learn Python' });
  await addNodes(db, pathId, [{ id: 'a', kind: 'topic', title: 'Loops' }]);
  return pathId;
}

describe('the path deck', () => {
  it('is made once, named after the path, and made again if deleted', async () => {
    const pathId = await setup();
    const deckId = await pathDeck(db, pathId);
    expect(await pathDeck(db, pathId)).toBe(deckId);
    expect((await getDeck(db, deckId))!.name).toBe('Python');
    expect((await getPath(db, pathId))!.deckId).toBe(deckId);
    await deleteDeck(db, deckId);
    expect(await pathDeck(db, pathId)).not.toBe(deckId);
  });
});

describe('study time', () => {
  it('counts a finished session in the day total and as a session on the path deck', async () => {
    const pathId = await setup();
    const [sessionId] = await addSessions(db, pathId, [{ nodeId: 'a', kind: 'learn', day: '2026-12-07', startMinute: 1080, minutes: 30 }]);
    const when = new Date(2026, 11, 7, 18, 40);
    await recordPathStudy(db, { id: sessionId, pathId }, 1500, when);
    await recordPathStudy(db, { id: sessionId, pathId }, 300, when);

    expect((await listSessions(db, pathId))[0]).toMatchObject({ status: 'done', seconds: 1800 });
    expect(await listActivity(db)).toEqual([{ day: '2026-12-07', cards: 0, seconds: 1800 }]);
    const events = await db.getAllAsync<{ type: string; deck_id: string; seconds: number }>("SELECT type, deck_id, seconds FROM study_events WHERE type = 'session'");
    expect(events).toEqual([{ type: 'session', deck_id: (await getPath(db, pathId))!.deckId, seconds: 1800 }]);
  });
});

describe('topic cards', () => {
  it('are the cards made from the lesson of the topic, in decks that still exist', async () => {
    const pathId = await setup();
    expect(await topicCards(db, 'a')).toEqual([]);
    await saveLesson(db, 'a', { body: 'Loops repeat.', keyPoints: [] });
    const lesson = (await getNode(db, 'a'))!.noteId!;
    const deckId = await pathDeck(db, pathId);
    const card = await createCard(db, deckId, { front: 'for?', back: 'repeats', noteId: lesson });
    await createCard(db, deckId, { front: 'other', back: 'x' });
    expect(await topicCards(db, 'a')).toEqual([{ id: card, deckId }]);
  });
});
