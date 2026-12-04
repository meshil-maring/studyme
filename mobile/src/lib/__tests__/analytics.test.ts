import { achievements, CATEGORY_NAMES, levelFor, lossLines, pathXp, todayNudge } from '@/lib/achievements';
import { accuracy, cardStats, deckStats, retention } from '@/lib/card-stats';
import { challengeProgress, completedChallenges, consistencyScore } from '@/lib/consistency';
import { daysBetween } from '@/lib/dates';
import { cleanGoals, dailyProgress, goalDays, goalLevel, goalsOn, UNDER_GOAL, weeklyProgress } from '@/lib/goals';
import { prediction, todayPlan, weekPlan } from '@/lib/insights';
import { oldestOffset, report } from '@/lib/reports';
import { MAX_CHANGE_PERCENT, percentChange, previousRange, sessions, timeOfDay, timeStats } from '@/lib/time-stats';
import { activity, card, deck, review, studyData, timeSpent } from '@/test-utils/study-data';

// Wednesday 11 March 2026; the week began on Sunday 8 March.
const today = new Date(2026, 2, 11, 12);

describe('goals', () => {
  const changes = [{ day: '2026-03-10', goals: { dailyMinutes: 30, weeklyMinutes: 60, weeklyDays: 2 } }];
  const days = activity(['2026-03-09', 1, 20 * 60], ['2026-03-10', 1, 20 * 60], ['2026-03-11', 1, 45 * 60]);

  it('judges each day by the goal set then', () => {
    // The 9th missed the default 30 minutes; the 10th missed the 30 set that day.
    expect(goalDays(days, changes)).toEqual(['2026-03-11']);
  });

  it('fills only the days that count for the streak, darker the longer the study', () => {
    const shade = (cards: number, minutes: number) => goalLevel({ cards, seconds: minutes * 60 }, 30);
    // No study, then under the goal (an outline), however many cards.
    expect([shade(0, 0), shade(40, 0), shade(25, 12), shade(0, 29)]).toEqual([0, UNDER_GOAL, UNDER_GOAL, UNDER_GOAL]);
    // Goal met: the goal, twice it, three times it or more.
    expect([30, 59, 60, 89, 90, 300].map((minutes) => shade(0, minutes))).toEqual([2, 2, 3, 3, 4, 4]);
    expect(goalLevel(undefined, 30)).toBe(0);
    // Filled on exactly the days the streak counts.
    const filled = [...days.values()].filter((d) => goalLevel(d, goalsOn(changes, d.day).dailyMinutes) > UNDER_GOAL).map((d) => d.day);
    expect(filled).toEqual(goalDays(days, changes));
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
    const short = consistencyScore(activity(['2026-03-11', 1, 30 * 60]), [], today);
    const long = consistencyScore(activity(['2026-03-11', 1, 10 * 3600]), [], today);
    expect(long).toEqual(short);
  });

  it('does not count today against you before you study', () => {
    const days = activity(...Array.from({ length: 7 }, (_, i): [string, number, number] => [`2026-03-${String(4 + i).padStart(2, '0')}`, 1, 1800]));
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

  it('caps the rise against the week before, which after a near-empty one would be huge', () => {
    expect(percentChange(1200, 600)).toEqual({ percent: 100, capped: false });
    expect(percentChange(300, 600)).toEqual({ percent: -50, capped: false });
    expect(percentChange(600, 600)).toEqual({ percent: 0, capped: false });
    expect(percentChange(600, 0)).toBeNull(); // nothing to compare with
    // 9.5 hours after 50 seconds would read +68,300%.
    expect(percentChange(9.5 * 3600, 50)).toEqual({ percent: MAX_CHANGE_PERCENT, capped: true });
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
  const data = studyData({ activity: activity(['2026-03-08', 60, 1800], ['2026-03-09', 50, 1800], ['2026-03-10', 1, 1800]) });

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

  it('counts a day for the streak only once the daily goal (30 minutes unless set) is reached', () => {
    const run = studyData({ activity: activity(['2026-03-09', 0, 1800], ['2026-03-10', 0, 1800], ['2026-03-11', 40, 600]) });
    // 3 + 6 for the streak; the 11th (10 minutes so far) doesn't count yet, however many cards.
    const { level, earned } = achievements(run, today);
    expect(level.bySource.streak).toBe(9);
    expect(earned.map((a) => a.id)).not.toContain('streak-3');
    expect(level.todayPlan).toMatchObject({ goalMet: false, goalMinutes: 30, minutesLeft: 20, streakBonus: 9, tomorrowBonus: 12, atRisk: null });
    expect(todayNudge(level).text).toBe('Study 20 more minutes today to count for your streak: +9 XP streak bonus.');
    // A goal set lower counts from then on.
    const lower = achievements({ ...run, goals: [{ day: '2026-03-11', goals: { dailyMinutes: 10, weeklyMinutes: 60, weeklyDays: 3 } }] }, today).level;
    expect(lower.todayPlan.goalMet).toBe(true);
  });

  it("caps a day's cards, so cramming doesn't beat studying every day", () => {
    const cram = achievements(studyData({ activity: activity(['2026-03-10', 1000, 0]) }), today).level.bySource;
    expect(cram.cards).toBe(150);
  });

  it('warns when a streak ends tonight, and says what studying today earns', () => {
    const days = activity(['2026-03-07', 10, 1800], ['2026-03-08', 10, 1800], ['2026-03-09', 10, 1800], ['2026-03-10', 10, 1800]);
    const { level } = achievements(studyData({ activity: days }), today);
    expect(level.todayPlan).toMatchObject({ atRisk: 4, streakBonus: 15 });
    expect(todayNudge(level)).toMatchObject({ warn: true });
    const done = achievements(studyData({ activity: new Map([...days, ['2026-03-11', { day: '2026-03-11', cards: 10, seconds: 1800 }]]) }), today).level;
    expect(todayNudge(done)).toEqual({ warn: false, text: 'Streak bonus earned today (+15). Come back tomorrow for +18.' });
  });

  it('gives nothing for ticking off a topic on a day without study, or a missed session when the path was studied anyway', () => {
    const data = studyData({
      activity: activity(['2026-03-10', 20, 0]),
      time: [timeSpent('t1', '2026-03-10', 900, { pathId: 'p1' })],
      wins: [
        { kind: 'topic', id: 't1', day: '2026-03-09', pathId: 'p1' },
        { kind: 'topic', id: 't2', day: '2026-03-10', pathId: 'p1' },
        { kind: 'missed', id: 's1', day: '2026-03-10', pathId: 'p1' },
        { kind: 'missed', id: 's2', day: '2026-03-09', pathId: 'p1' },
      ],
    });
    expect(achievements(data, today).level.bySource).toMatchObject({ paths: 20, missed: -5 });
    expect(pathXp(data, 'p1', today).parts).toMatchObject({ topics: 20, missed: -5, time: 15 });
  });

  it('gives XP for quizzes, exercises and learning paths, without counting repeats', () => {
    const data = studyData({
      activity: activity(['2026-03-11', 0, 0]), // a study day, for the topic finished on it
      wins: [
        { kind: 'quiz', id: 'q1', day: '2026-03-10', percent: 40 },
        { kind: 'quiz', id: 'q1', day: '2026-03-10', percent: 100 }, // same quiz, same day: the best counts
        { kind: 'quiz', id: 'q1', day: '2026-03-11', percent: 0 },
        { kind: 'exercise', id: 'e1', day: '2026-03-10', difficulty: 'hard' },
        { kind: 'exercise', id: 'e1', day: '2026-03-11', difficulty: 'hard' }, // solved again: no more
        { kind: 'topic', id: 't1', day: '2026-03-11' },
        { kind: 'session', id: 's1', day: '2026-03-11' },
      ],
    });
    const { level, earned } = achievements(data, today);
    expect(level.bySource).toMatchObject({ quizzes: 20 + 5, practice: 30, paths: 20 + 10 });
    expect(earned.map((a) => a.id)).toEqual(expect.arrayContaining(['quizzes-1', 'quiz-perfect', 'exercises-1', 'topics-1']));
    expect(level.bySource.badges).toBe(5 * 50); // and the first study session
  });

  it('has an unbreakable badge in every category, worth more XP', () => {
    const { list } = achievements(studyData(), today);
    for (const category of Object.keys(CATEGORY_NAMES)) {
      expect(list.filter((a) => a.category === category && a.unbreakable)).toHaveLength(1);
    }
    expect(list.find((a) => a.id === 'streak-365')).toMatchObject({ unbreakable: true, title: 'Unbreakable: 365-day streak' });
    const year = Array.from({ length: 365 }, (_, i): [string, number, number] => {
      const d = new Date(2025, 2, 12 + i);
      return [`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, 0, 1800];
    });
    const { earned, totals } = achievements(studyData({ activity: activity(...year) }), today);
    expect(earned.find((a) => a.id === 'streak-365')?.earnedOn).toBe('2026-03-11');
    expect(totals).toMatchObject({ studyDays: 365, currentStreak: 365, longestStreak: 365 });
  });

  it('takes XP away for missed sessions and a lost streak, but never below 0', () => {
    // A 3-day streak (1st–3rd) lost on the 4th, and a session missed on the 10th.
    const data = studyData({
      activity: activity(['2026-03-01', 50, 1800], ['2026-03-02', 50, 1800], ['2026-03-03', 50, 1800]),
      wins: [{ kind: 'missed', id: 's1', day: '2026-03-10' }],
    });
    const { level } = achievements(data, today);
    expect(level.bySource).toMatchObject({ lostStreak: -20, missed: -5 });
    expect(level.lostThisWeek).toBe(-5);
    // The streak was lost last week, so only the session is this week's.
    expect(lossLines(level)).toEqual(['−5 XP: 1 planned path session missed.']);
    // Nothing earned yet: nothing to lose.
    expect(achievements(studyData({ wins: [{ kind: 'missed', id: 's1', day: '2026-03-10' }] }), today).level.points).toBe(0);
  });

  it('says which rule took XP away, since a day with some study can still miss the goal', () => {
    // A 3-day streak (5th–7th) ended on Sunday the 8th: studied, but only 10 of 30 minutes.
    const data = studyData({
      activity: activity(['2026-03-05', 0, 1800], ['2026-03-06', 0, 1800], ['2026-03-07', 0, 1800], ['2026-03-08', 30, 600]),
      wins: [
        { kind: 'missed', id: 's1', day: '2026-03-09' },
        { kind: 'missed', id: 's2', day: '2026-03-10' },
      ],
    });
    const { level } = achievements(data, today);
    expect(level.lostThisWeek).toBe(-30);
    expect(level.lossesThisWeek).toEqual([
      { day: '2026-03-08', source: 'lostStreak', xp: -20, streak: 3 },
      { day: '2026-03-09', source: 'missed', xp: -5 },
      { day: '2026-03-10', source: 'missed', xp: -5 },
    ]);
    expect(lossLines(level)).toEqual([
      '−20 XP: Sunday missed the daily goal, ending a 3-day streak.',
      '−10 XP: 2 planned path sessions missed.',
    ]);
  });

  it("doesn't count a streak as lost before today is over, or when a freeze covers the day", () => {
    const days = Array.from({ length: 7 }, (_, i): [string, number, number] => [`2026-03-0${i + 1}`, 1, 1800]);
    // Studied the 1st–7th (a freeze earned), missed the 8th (frozen), studied the 9th and 10th.
    const data = studyData({ activity: activity(...days, ['2026-03-09', 1, 1800], ['2026-03-10', 1, 1800]) });
    expect(achievements(data, today).level.bySource.lostStreak).toBe(0);
  });
});

describe('reports', () => {
  const data = studyData({
    activity: activity(['2026-02-20', 5, 600], ['2026-03-02', 2, 300], ['2026-03-09', 12, 1800]),
    decks: [deck('d1', 'Biology')],
    reviews: Array.from({ length: 12 }, (_, i) => review('2026-03-09', i < 3 ? 'ok' : 'hard', `c${i}`)),
  });

  it('compares the week with the one before and says what to improve', () => {
    const r = report(data, 'week', today);
    expect(r).toMatchObject({ seconds: 1800, activeDays: 1, cards: 12, accuracy: 25, goalMet: 1 });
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
    // 150 a week, 30 done, Wednesday to Saturday: 120 over 4 days, the 30-minute daily goal each.
    expect(weekPlan(data, today).map((d) => d.minutes)).toEqual([30, 30, 30, 30]);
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
