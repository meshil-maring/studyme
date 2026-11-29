import type { SQLiteDatabase } from 'expo-sqlite';

import { recordReview, recordStudyTime } from '@/data/activity';
import { loadStudyData } from '@/data/analytics';
import { createCard, deleteCard } from '@/data/cards';
import { createDeck, deleteDeck } from '@/data/decks';
import { addReadingTime, addSessionTime, saveReview } from '@/data/events';
import { createFolder } from '@/data/folders';
import { listGoals, saveGoals } from '@/data/goals';
import { createNote } from '@/data/notes';
import { getReminder, setReminder } from '@/data/reminders';
import { clearAccountData, collectChanges } from '@/data/sync';
import { cardStats, dueCardIds } from '@/lib/card-stats';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;
beforeEach(async () => {
  db = await createTestDb();
});

const at = (day: number, hour = 10, minute = 0) => new Date(2026, 2, day, hour, minute);

describe('study events', () => {
  it('is empty to start with', async () => {
    const data = await loadStudyData(db);
    expect(data).toMatchObject({ reviews: [], time: [], goals: [], cards: [], decks: [] });
    expect(data.activity.size).toBe(0);
  });

  it('keeps one review when a card is rated again in the same round', async () => {
    await saveReview(db, { id: 'r1', cardId: 'c1', deckId: 'd1', rating: 'hard' }, at(9));
    await saveReview(db, { id: 'r1', cardId: 'c1', deckId: 'd1', rating: 'easy' }, at(9, 10, 1));
    expect((await loadStudyData(db)).reviews).toEqual([{ cardId: 'c1', deckId: 'd1', day: '2026-03-09', hour: 10, rating: 'easy' }]);
  });

  it('grows a session as time is saved, and splits it at midnight', async () => {
    await addSessionTime(db, 's1', 'd1', 10, at(9, 23, 59));
    await addSessionTime(db, 's1', 'd1', 10, at(9, 23, 59));
    await addSessionTime(db, 's1', 'd1', 10, at(10, 0, 1));
    await addSessionTime(db, 's1', 'd1', 0, at(10, 0, 2)); // nothing to add
    const { time } = await loadStudyData(db);
    expect(time.map((t) => [t.day, t.seconds, t.hour])).toEqual([
      ['2026-03-09', 20, 23],
      ['2026-03-10', 10, 0],
    ]);
  });

  it("files an event under the student's own day and hour", async () => {
    await saveReview(db, { id: 'r1', cardId: 'c1', deckId: 'd1', rating: 'ok' }, at(9, 23, 30));
    expect((await loadStudyData(db)).reviews[0]).toMatchObject({ day: '2026-03-09', hour: 23 });
  });

  it("groups note reading under the note's top folder", async () => {
    const classId = await createFolder(db, { parentId: null, name: 'Class 10' });
    const subject = await createFolder(db, { parentId: classId, name: 'Physics' });
    const note = await createNote(db, subject, { title: 'Motion', style: 'plain' });
    await addReadingTime(db, 'v1', note, 60, at(9));
    const data = await loadStudyData(db);
    expect(data.time[0]).toMatchObject({ type: 'reading', noteId: note, seconds: 60 });
    expect(data.noteFolders.get(note)).toBe('Class 10');
  });

  it('keeps the history of deleted cards and decks, but asks for no revision of them', async () => {
    const deck = await createDeck(db, { name: 'Biology', description: '' });
    const one = await createCard(db, deck, { front: 'a', back: 'b' });
    const two = await createCard(db, deck, { front: 'c', back: 'd' });
    await saveReview(db, { id: 'r1', cardId: one, deckId: deck, rating: 'ok' }, at(1));
    await saveReview(db, { id: 'r2', cardId: two, deckId: deck, rating: 'ok' }, at(1));
    await deleteCard(db, one);
    expect(dueCardIds(await loadStudyData(db), at(20))).toEqual([two]);
    await deleteDeck(db, deck);
    const stats = cardStats(await loadStudyData(db), at(20));
    expect(stats).toMatchObject({ trackedReviews: 2, created: 2, cards: 0, due: 0, decks: [] });
  });

  it('replaces a goal changed twice in a day, and keeps earlier days', async () => {
    const goals = { dailyMinutes: 20, weeklyMinutes: 100, weeklyDays: 4 };
    await saveGoals(db, goals, at(1));
    await saveGoals(db, { ...goals, dailyMinutes: 30 }, at(9));
    await saveGoals(db, { ...goals, dailyMinutes: 45 }, at(9, 11));
    expect((await listGoals(db)).map((g) => [g.day, g.goals.dailyMinutes])).toEqual([
      ['2026-03-01', 20],
      ['2026-03-09', 45],
    ]);
  });

  it('queues events to sync, and removes them on sign-out', async () => {
    await saveReview(db, { id: 'r1', cardId: 'c1', deckId: 'd1', rating: 'ok' }, at(9));
    await recordReview(db, at(9));
    await recordStudyTime(db, 30, at(9));
    const { changes } = await collectChanges(db);
    expect(changes.map((c) => c.table).sort()).toEqual(['study_days', 'study_events']);
    await clearAccountData(db);
    expect((await loadStudyData(db)).reviews).toEqual([]);
  });

  it('keeps the reminder on this device, ignoring nonsense', async () => {
    expect((await getReminder(db)).enabled).toBe(false);
    await setReminder(db, { enabled: true, hour: 7, minute: 30, days: [1, 3] });
    expect(await getReminder(db)).toEqual({ enabled: true, hour: 7, minute: 30, days: [1, 3] });
    await setReminder(db, { enabled: true, hour: 99, minute: -1, days: [9, 2] });
    expect(await getReminder(db)).toMatchObject({ hour: 18, minute: 0, days: [2] });
  });
});
