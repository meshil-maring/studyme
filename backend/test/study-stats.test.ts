import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { schedules, streaks } from '../src/mcp/stats.ts';
import type { SyncResponse } from '../src/sync/sync.ts';
import { createTestServer } from './helpers.ts';
import { callTool, connect, registerClient, useServer } from './mcp-client.ts';

// Study history from the app reaches the server through sync, and only its owner (and the AI
// apps they connected) can read it.

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer();
  useServer(server);
});
afterAll(() => server.close());

const at = '2026-03-10T10:00:00.000Z';
const change = (table: string, id: string, data: Record<string, unknown>) => ({ table, id, data: { id, ...data }, modifiedAt: at });
const review = (id: string, day: string, rating: string, cardId = 'c1') =>
  change('study_events', id, {
    type: 'review',
    day,
    hour: 10,
    occurred_at: `${day}T10:00:00.000Z`,
    deck_id: 'd1',
    card_id: cardId,
    rating,
    seconds: 0,
  });

async function syncAs(cookie: string, changes: unknown[]): Promise<SyncResponse> {
  const res = await server.app.request('http://localhost:4000/api/sync', {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json', origin: 'http://localhost:8081' },
    body: JSON.stringify({ cursor: 0, changes }),
  });
  expect(res.status).toBe(200);
  return (await res.json()) as SyncResponse;
}

async function signedIn(email: string) {
  const { cookie } = await server.signUp(email);
  const token = await connect(cookie, await registerClient());
  return { cookie, token };
}

describe('study statistics', () => {
  it('syncs study events, without saving a repeated one twice', async () => {
    const { cookie } = await signedIn('events@example.com');
    await syncAs(cookie, [review('r1', '2026-03-09', 'ok'), review('r1', '2026-03-09', 'ok')]);
    const again = await syncAs(cookie, [review('r1', '2026-03-09', 'ok')]);
    expect(again.changes.filter((c) => c.table === 'study_events')).toHaveLength(1);
  });

  it('gives an AI app the measured numbers, adding up devices', async () => {
    const { cookie, token } = await signedIn('stats@example.com');
    await syncAs(cookie, [
      change('decks', 'd1', { name: 'Biology', description: '', created_at: at, updated_at: at, deleted_at: null, study_seconds: 1500 }),
      change('cards', 'c1', { deck_id: 'd1', front: 'Mitochondria?', back: 'Energy', created_at: at, updated_at: at, deleted_at: null }),
      change('cards', 'c2', { deck_id: 'd1', front: 'Ribosome?', back: 'Protein', created_at: at, updated_at: at, deleted_at: null }),
      change('study_days', '2026-03-09:a', { day: '2026-03-09', cards: 1, seconds: 600 }),
      change('study_days', '2026-03-09:b', { day: '2026-03-09', cards: 0, seconds: 600 }),
      change('study_days', '2026-03-10:a', { day: '2026-03-10', cards: 1, seconds: 300 }),
      change('study_events', 'goal:2026-03-01', {
        type: 'goal',
        day: '2026-03-01',
        hour: 9,
        occurred_at: '2026-03-01T09:00:00.000Z',
        data: JSON.stringify({ dailyMinutes: 20, weeklyMinutes: 100, weeklyDays: 4 }),
      }),
      review('r1', '2026-03-09', 'ok'),
      review('r2', '2026-03-10', 'hard'),
    ]);

    const { data } = await callTool(token, 'get_study_stats', { today: '2026-03-10' });
    expect(data.goals).toEqual({ dailyMinutes: 20, weeklyMinutes: 100, weeklyDays: 4 });
    // As in the app, only days that reached the daily goal count: the 9th (20 minutes over two
    // devices) does, the 10th (5 minutes) doesn't, though it is still a day studied.
    expect(data.streakDays).toEqual({ current: 1, longest: 1 });
    expect(data.last7Days).toEqual({ daysStudied: 2, studyMinutes: 25, cardsReviewed: 2, daysDailyGoalMet: 1 });
    expect(data.flashcards).toMatchObject({ cards: 2, reviewsOnRecord: 2, accuracyPercent: 50, dueToday: 0, notReviewedYet: 1 });
    expect(data.subjects).toEqual([
      { deckId: 'd1', name: 'Biology', cards: 2, reviews: 2, accuracyPercent: 50, mastered: 0, dueToday: 0, studyMinutes: 25 },
    ]);
    expect(data.difficultCards).toEqual([{ deck: 'Biology', front: 'Mitochondria?', hardRatings: 1, reviews: 2 }]);
  });

  it('shows another user none of it, and null rather than made-up figures', async () => {
    const { token } = await signedIn('nobody@example.com');
    const { data } = await callTool(token, 'get_study_stats', { today: '2026-03-10' });
    expect(data.allTime).toEqual({ daysStudied: 0, studyMinutes: 0, cardsReviewed: 0 });
    expect(data.goals).toEqual({ dailyMinutes: 30, weeklyMinutes: 150, weeklyDays: 5 }); // the app's defaults
    expect(data.streakDays).toEqual({ current: 0, longest: 0 });
    expect(data.flashcards.accuracyPercent).toBeNull();
    expect(data.subjects).toEqual([]);
  });
});

// The same cases as mobile/src/lib/__tests__/streaks.test.ts and srs.test.ts.
describe('rules shared with the app', () => {
  const days = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => `2026-03-${String(from + i).padStart(2, '0')}`);

  it('spends a freeze on a missed day after 7 study days', () => {
    expect(streaks([...days(1, 7), '2026-03-09'], '2026-03-09')).toEqual({ current: 8, longest: 8 });
    expect(streaks([...days(1, 7), '2026-03-10'], '2026-03-10')).toEqual({ current: 1, longest: 7 });
  });

  it('masters a card only through spaced successes', () => {
    const at = (day: string) => ({ card_id: 'c', day, rating: 'ok' });
    const spaced = schedules(['2026-01-01', '2026-01-04', '2026-01-11', '2026-01-25'].map(at)).get('c')!;
    expect(spaced).toMatchObject({ mastered: true, due: '2026-02-24' });
    const crammed = schedules(Array.from({ length: 6 }, () => at('2026-01-01'))).get('c')!;
    expect(crammed).toMatchObject({ mastered: false, due: '2026-01-04' });
  });
});
