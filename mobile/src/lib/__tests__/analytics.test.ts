import { achievements, levelFor } from '@/lib/achievements';
import { accuracy, cardStats, deckStats, retention } from '@/lib/card-stats';
import { challengeProgress, completedChallenges, consistencyScore } from '@/lib/consistency';
import { daysBetween } from '@/lib/dates';
import { cleanGoals, dailyProgress, goalDays, weeklyProgress } from '@/lib/goals';
import { prediction, todayPlan, weekPlan } from '@/lib/insights';
import { oldestOffset, report } from '@/lib/reports';
import { previousRange, sessions, timeOfDay, timeStats } from '@/lib/time-stats';
import { activity, card, deck, review, studyData, timeSpent } from '@/test-utils/study-data';

// Wednesday 11 March 2026; the week began on Sunday 8 March.
const today = new Date(2026, 2, 11, 12);

describe('goals', () => {
  const changes = [{ day: '2026-03-10', goals: { dailyMinutes: 30, weeklyMinutes: 60, weeklyDays: 2 } }];
  const days = activity(['2026-03-09', 1, 20 * 60], ['2026-03-10', 1, 20 * 60], ['2026-03-11', 1, 45 * 60]);

  it('judges each day by the goal set then', () => {
    // The 9th met the default 15 minutes; the 10th missed the new 30.
    expect(goalDays(days, changes)).toEqual(['2026-03-09', '2026-03-11']);
  });

  it('shows completed and remaining time, capped at 100%', () => {
    expect(dailyProgress(days, changes, new Date(2026, 2, 10))).toMatchObject({ percent: 66, remainingSeconds: 600, met: false });
    expect(dailyProgress(days, changes, today)).toMatchObject({ percent: 100, remainingSeconds: 0, met: true });
  });

  it('adds up the week so far', () => {
    expect(weeklyProgress(days, changes, today)).toMatchObject({ seconds: 85 * 60, days: 3, targetDays: 2, met: true });
  });

  it('keeps goals within limits', () => {
    expect(cleanGoals({ dailyMinutes: 0, weeklyMinutes: 1e9, weeklyDays: Number.NaN })).toEqual({
      dailyMinutes: 5,
      weeklyMinutes: 3600,
      weeklyDays: 5,
    });
  });
});

describe('consistency score', () => {
  it('has none without history', () => {
    expect(consistencyScore(new Map(), [], today)).toBeNull();
  });

  it('does not give a new student 100 for one day', () => {
    expect(consistencyScore(activity(['2026-03-11', 1, 3600]), [], today)).toMatchObject({ days: 7, score: 14 });
  });

  it('does not reward hours beyond the goal', () => {
    const short = consistencyScore(activity(['2026-03-11', 1, 15 * 60]), [], today);
    const long = consistencyScore(activity(['2026-03-11', 1, 10 * 3600]), [], today);
    expect(long).toEqual(short);
  });

  it('does not count today against you before you study', () => {
    const days = activity(...Array.from({ length: 7 }, (_, i): [string, number, number] => [`2026-03-${String(4 + i).padStart(2, '0')}`, 1, 900]));
    expect(consistencyScore(days, [], today)?.score).toBe(100);
  });
});

describe('challenges', () => {
  const days = activity(['2026-03-08', 30, 0], ['2026-03-09', 25, 0], ['2026-02-02', 50, 0]);

  it('shows where this week and month stand', () => {
    const progress = challengeProgress(days, today);
    expect(progress.find((c) => c.id === 'week-cards')).toMatchObject({ value: 50, done: true });
    expect(progress.find((c) => c.id === 'month-cards')).toMatchObject({ value: 55, done: false });
  });

  it('lists each completion once, on the day it happened', () => {
    expect(completedChallenges(days).map((c) => [c.challenge.id, c.day])).toEqual([
      ['week-cards', '2026-02-02'],
      ['week-cards', '2026-03-09'],
    ]);
  });
});

describe('study time', () => {
  const data = studyData({
    activity: activity(['2026-03-02', 0, 600], ['2026-03-07', 0, 6000], ['2026-03-09', 2, 900], ['2026-03-11', 1, 300]),
    time: [
      timeSpent('s1:d1:2026-03-09', '2026-03-09', 600),
      timeSpent('s1:d2:2026-03-09', '2026-03-09', 300, { deckId: 'd2' }),
      timeSpent('v1:n1:2026-03-11', '2026-03-11', 300, { type: 'reading', deckId: null, noteId: 'n1', hour: 22 }),
    ],
    decks: [deck('d1', 'Biology'), deck('d2', 'Chemistry', true)],
    noteFolders: new Map([['n1', 'Class 10']]),
  });

  it('compares a week still going with the same days of the week before', () => {
    expect(previousRange('week', today, 0)).toMatchObject({ start: new Date(2026, 2, 1), end: new Date(2026, 2, 4) });
    const stats = timeStats(data, 'week', today);
    expect(stats).toMatchObject({ seconds: 1200, previousSeconds: 600, activeDays: 2, elapsedDays: 4, dailyAverageSeconds: 300 });
    expect(stats.bestDay?.day).toBe('2026-03-09');
  });

  it('counts a mixed-deck round as one session, and keeps deleted decks named', () => {
    const stats = timeStats(data, 'week', today);
    expect(sessions(data.time)).toHaveLength(2);
    expect(stats).toMatchObject({ sessionCount: 2, averageSessionSeconds: 600 });
    expect(stats.deckTime.map((d) => [d.name, d.seconds])).toEqual([['Biology', 600], ['Chemistry (deleted)', 300]]);
    expect(stats.readingTime).toEqual([{ key: 'Class 10', name: 'Class 10', seconds: 300 }]);
  });

  it('puts late-night hours under Night', () => {
    const parts = timeOfDay([timeSpent('a', '2026-03-09', 60, { hour: 23 }), timeSpent('b', '2026-03-09', 60, { hour: 2 })]);
    expect(parts.find((p) => p.label === 'Night')?.seconds).toBe(120);
  });

  it('has a bar per day, hour or month', () => {
    expect(timeStats(data, 'day', today).buckets).toHaveLength(24);
    expect(timeStats(data, 'week', today).buckets).toHaveLength(7);
    expect(timeStats(data, 'month', today).buckets).toHaveLength(31);
    expect(timeStats(data, 'year', today).buckets[2]).toMatchObject({ seconds: 7800, cards: 3 });
  });

  it('counts calendar days across daylight-saving changes', () => {
    expect(daysBetween(new Date(2026, 2, 1), new Date(2026, 3, 1))).toBe(31);
  });
});

describe('flashcard statistics', () => {
  const data = studyData({
    activity: activity(['2026-03-09', 4, 60], ['2026-01-01', 7, 0]),
    decks: [deck('d1', 'Biology'), deck('gone', 'Old', true)],
    cards: [card('c1'), card('c2'), card('c3'), card('c4', 'd1', true), card('c5', 'gone')],
    reviews: [
      review('2026-03-09', 'ok', 'c1'),
      review('2026-03-09', 'hard', 'c2'),
      review('2026-03-09', 'ok', 'c4'),
      review('2026-03-10', 'hard', 'c2'),
      review('2026-03-09', 'ok', 'c5', 'gone'),
    ],
  });

  it('tells attempts from unique cards, and ignores deleted cards for due counts', () => {
    expect(cardStats(data, new Date(2026, 2, 20))).toMatchObject({
      created: 5,
      cards: 3,
      totalReviews: 11,
      trackedReviews: 5,
      uniqueReviewed: 4,
      mastered: 0,
      due: 2,
      unseen: 1,
      accuracy: 60,
    });
  });

  it('gives no accuracy or retention without the reviews to support it', () => {
    expect(accuracy([])).toBeNull();
    expect(retention(data.reviews)).toEqual({ percent: null, reviews: 1 });
  });

  it('works out retention from reviews on later days only', () => {
    const reviews = Array.from({ length: 10 }, (_, i) => [
      review('2026-03-01', 'hard', `c${i}`),
      review('2026-03-02', i < 8 ? 'ok' : 'hard', `c${i}`),
    ]).flat();
    expect(retention(reviews.sort((a, b) => a.day.localeCompare(b.day)))).toEqual({ percent: 80, reviews: 10 });
  });

  it('lists the cards rated Hard', () => {
    expect(cardStats(data, today).difficult.map((c) => [c.id, c.hard])).toEqual([['c2', 2]]);
  });

  it('only calls a subject strong or weak with enough reviews', () => {
    const many = (rating: 'ok' | 'hard', count: number) => Array.from({ length: count }, () => review('2026-03-09', rating));
    const standingOf = (reviews: ReturnType<typeof many>) =>
      deckStats(studyData({ decks: [deck('d1', 'Biology')], reviews }), today)[0].standing;
    expect(standingOf(many('hard', 9))).toBe('not-enough');
    expect(standingOf(many('hard', 10))).toBe('needs-work');
    expect(standingOf(many('ok', 10))).toBe('strong');
  });
});

describe('achievements', () => {
  const data = studyData({ activity: activity(['2026-03-08', 60, 1800], ['2026-03-09', 50, 1800], ['2026-03-10', 1, 0]) });

  it('earns each once, on the day the history reached it', () => {
    const { earned } = achievements(data, today);
    const on = Object.fromEntries(earned.map((a) => [a.id, a.earnedOn]));
    expect(on).toMatchObject({ 'first-session': '2026-03-08', 'streak-3': '2026-03-10', 'cards-100': '2026-03-09', 'time-1': '2026-03-09' });
    expect(on['streak-7']).toBeUndefined();
    expect(achievements(data, today).earned).toEqual(earned); // working it out again adds nothing
  });

  it('gives points and levels', () => {
    expect(levelFor(0)).toMatchObject({ level: 1, next: 100 });
    expect(levelFor(299)).toMatchObject({ level: 2 });
    expect(levelFor(300)).toMatchObject({ level: 3, next: 600 });
    expect(achievements(studyData(), today).level.points).toBe(0);
    // A day's minutes stop counting after two hours.
    const long = studyData({ activity: activity(['2026-03-08', 0, 10 * 3600]) });
    expect(achievements(long, today).level.points).toBeLessThan(500);
  });
});

describe('reports', () => {
  const data = studyData({
    activity: activity(['2026-02-20', 5, 600], ['2026-03-02', 2, 300], ['2026-03-09', 12, 1200]),
    decks: [deck('d1', 'Biology')],
    reviews: Array.from({ length: 12 }, (_, i) => review('2026-03-09', i < 3 ? 'ok' : 'hard', `c${i}`)),
  });

  it('compares the week with the one before and says what to improve', () => {
    const r = report(data, 'week', today);
    expect(r).toMatchObject({ seconds: 1200, activeDays: 1, cards: 12, accuracy: 25, goalMet: 1 });
    expect(r.previous).toMatchObject({ seconds: 300, activeDays: 1, cards: 2 });
    expect(r.toImprove).toContain('Biology: 25% of reviews remembered.');
  });

  it('reaches back to the first study', () => {
    expect(oldestOffset(data, 'week', today)).toBe(-3);
    expect(oldestOffset(data, 'month', today)).toBe(-1);
    expect(oldestOffset(studyData(), 'week', today)).toBe(0);
    expect(report(data, 'month', today, -1)).toMatchObject({ seconds: 600, activeDays: 1, accuracy: null });
  });
});

describe('insights', () => {
  it('plans due cards and the rest of the daily goal', () => {
    const data = studyData({ decks: [deck('d1', 'Biology')], cards: [card('c1')], reviews: [review('2026-03-01', 'ok')] });
    expect(todayPlan(data, today).map((t) => t.id)).toEqual(['due', 'goal']);
  });

  it('shares the rest of the weekly goal over the days left', () => {
    const data = studyData({ activity: activity(['2026-03-09', 0, 30 * 60]) });
    // 90 a week, 30 done, Wednesday to Saturday: never less than the 15-minute daily goal.
    expect(weekPlan(data, today).map((d) => d.minutes)).toEqual([15, 15, 15, 15]);
  });

  it('does not predict from too little history', () => {
    expect(prediction(studyData({ activity: activity(['2026-03-09', 1, 60]) }), today)).toBeNull();
    expect(prediction(studyData({ activity: activity(['2026-02-26', 10, 600]) }), today)).toMatchObject({ basedOnDays: 14, studyDays: 2 });
  });
});

describe('a large history', () => {
  it('works out everything quickly', () => {
    const day = (i: number) => new Date(Date.UTC(2023, 0, 1 + i)).toISOString().slice(0, 10);
    const data = studyData({
      activity: activity(...Array.from({ length: 1100 }, (_, i): [string, number, number] => [day(i), 50, 900])),
      decks: Array.from({ length: 30 }, (_, i) => deck(`d${i}`, `Deck ${i}`)),
      cards: Array.from({ length: 5000 }, (_, i) => card(`c${i}`, `d${i % 30}`)),
      reviews: Array.from({ length: 50_000 }, (_, i) => review(day(Math.floor(i / 46)), i % 5 ? 'ok' : 'hard', `c${i % 5000}`, `d${(i % 5000) % 30}`)),
      time: Array.from({ length: 3000 }, (_, i) => timeSpent(`s${i}:d1:x`, day(i % 1100), 300)),
    });
    const started = Date.now();
    cardStats(data, today);
    achievements(data, today);
    report(data, 'month', today);
    timeStats(data, 'year', today);
    // About 1.5s alone; the room is for a machine busy running the other tests.
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);
});
