import { memoryKey, type MemoryItem, type MemoryReview } from '@/lib/memories';
import {
  cleanPrefs,
  DEFAULT_PREFS,
  DUE_DAYS,
  dueReviewAlerts,
  kindOf,
  recallAlerts,
  streakSaverAlerts,
  weeklySummaryAlert,
  type AlertTime,
} from '@/lib/notifications';
import { activity, card, deck, review, studyData } from '@/test-utils/study-data';

const at = (hour: number, minute = 0): AlertTime => ({ enabled: true, hour, minute });
// Wednesday, December 9 2026, at noon.
const NOW = new Date(2026, 11, 9, 12, 0);

describe('notification choices', () => {
  it('keeps what was saved and puts the default where something is missing or broken', () => {
    expect(cleanPrefs(null)).toEqual(DEFAULT_PREFS);
    expect(cleanPrefs({ streakSaver: { enabled: false, hour: 21, minute: 30 }, dueReviews: { hour: 99 }, aiResults: 'yes' })).toEqual({
      ...DEFAULT_PREFS,
      streakSaver: { enabled: false, hour: 21, minute: 30 },
    });
  });

  it('tells each kind by its id; ids of none are study reminders from older versions', () => {
    expect(kindOf('path-session-abc')).toBe('pathSession');
    expect(kindOf('streak-saver-2026-12-09')).toBe('streakSaver');
    expect(kindOf('study-reminder-1')).toBe('studyReminder');
    expect(kindOf('5f0c-old')).toBeNull();
  });
});

describe('streak saver', () => {
  const days = (...list: [string, number][]) => activity(...list.map(([day, minutes]): [string, number, number] => [day, 0, minutes * 60]));

  it('nudges tonight while the daily goal is not met, saying how much is left', () => {
    const data = studyData({ activity: days(['2026-12-07', 30], ['2026-12-08', 30], ['2026-12-09', 10]) });
    expect(streakSaverAlerts(data, at(20), NOW)).toEqual([
      {
        id: 'streak-saver-2026-12-09',
        at: new Date(2026, 11, 9, 20, 0),
        title: 'Keep your 2-day streak going',
        body: 'Study 20 more minutes today to reach your daily goal.',
        url: '/',
      },
    ]);
  });

  it('warns when a streak of 3 days or more, with no freeze, ends tonight', () => {
    const data = studyData({ activity: days(['2026-12-06', 30], ['2026-12-07', 30], ['2026-12-08', 30]) });
    expect(streakSaverAlerts(data, at(20), NOW)).toEqual([
      expect.objectContaining({ title: 'Your 3-day streak ends tonight', body: 'Study 30 minutes to keep it, or lose 20 XP.' }),
    ]);
  });

  it('once today counts, waits for tomorrow evening', () => {
    const data = studyData({ activity: days(['2026-12-08', 30], ['2026-12-09', 45]) });
    expect(streakSaverAlerts(data, at(20), NOW)).toEqual([
      {
        id: 'streak-saver-2026-12-10',
        at: new Date(2026, 11, 10, 20, 0),
        title: 'Keep your 2-day streak going',
        body: 'Study 30 minutes today to reach your daily goal.',
        url: '/',
      },
    ]);
  });

  it('says nothing without a streak, once its time has passed, or when off', () => {
    const streak = studyData({ activity: days(['2026-12-08', 30]) });
    expect(streakSaverAlerts(studyData({ activity: days(['2026-12-01', 30]) }), at(20), NOW)).toEqual([]);
    expect(streakSaverAlerts(streak, at(11, 30), NOW)).toEqual([]);
    expect(streakSaverAlerts(streak, { ...at(20), enabled: false }, NOW)).toEqual([]);
  });
});

describe('due reviews', () => {
  const MORNING = new Date(2026, 11, 9, 7, 0);
  // Hard yesterday: due today. OK yesterday, the first time: due in three days.
  const cards = studyData({
    reviews: [review('2026-12-08', 'hard', 'c1'), review('2026-12-08', 'ok', 'c2')],
    cards: [card('c1'), card('c2')],
    decks: [deck('d1', 'Biology')],
  });

  it('says each morning how many are due, counting as if nothing is revised before then', () => {
    const alerts = dueReviewAlerts(cards, null, at(8), MORNING);
    expect(alerts).toHaveLength(DUE_DAYS);
    expect(alerts.slice(0, 3).map((a) => [a.id, a.at, a.title, a.url])).toEqual([
      ['due-reviews-2026-12-09', new Date(2026, 11, 9, 8, 0), '1 flashcard is due today', '/revise?due=1'],
      ['due-reviews-2026-12-10', new Date(2026, 11, 10, 8, 0), '1 flashcard is due today', '/revise?due=1'],
      ['due-reviews-2026-12-11', new Date(2026, 11, 11, 8, 0), '2 flashcards are due today', '/revise?due=1'],
    ]);
  });

  it("leaves out today once its time has passed, and days with nothing due", () => {
    const one = studyData({ reviews: [review('2026-12-08', 'ok', 'c2')], cards: [card('c2')], decks: [deck('d1', 'Biology')] });
    expect(dueReviewAlerts(one, null, at(8), NOW).map((a) => a.id)).toEqual([
      'due-reviews-2026-12-11',
      'due-reviews-2026-12-12',
      'due-reviews-2026-12-13',
      'due-reviews-2026-12-14',
      'due-reviews-2026-12-15',
    ]);
    expect(dueReviewAlerts(studyData(), null, at(8), NOW)).toEqual([]);
    expect(dueReviewAlerts(cards, null, { ...at(8), enabled: false }, MORNING)).toEqual([]);
  });

  it('counts Memories questions coming back, and opens Memories when no cards are due', () => {
    const item: MemoryItem = {
      key: memoryKey('tab', 'q1'),
      tabId: 'tab',
      noteId: 'note',
      noteTitle: 'Heart',
      tabTitle: 'Quiz',
      question: { id: 'q1', type: 'true_false', question: 'The heart has four chambers', answer: true, explanation: '' },
    };
    const reviews: MemoryReview[] = [{ key: item.key, day: '2026-12-08', rating: 'hard' }];
    const [first] = dueReviewAlerts(studyData(), { items: [item], reviews }, at(8), MORNING);
    expect(first).toMatchObject({ title: '1 Memories question is due today', url: '/memories' });
    const [both] = dueReviewAlerts(cards, { items: [item], reviews }, at(8), MORNING);
    expect(both).toMatchObject({ title: '1 flashcard and 1 Memories question are due today', url: '/revise?due=1' });
  });
});

describe('weekly summary', () => {
  it('looks back on Sunday at the week that ended on Saturday', () => {
    // Sunday and Monday met the 30-minute goal; Tuesday was 10 minutes.
    const data = studyData({ activity: activity(['2026-12-06', 0, 1800], ['2026-12-07', 0, 1800], ['2026-12-08', 0, 600]) });
    const [alert] = weeklySummaryAlert(data, at(18), NOW);
    expect(alert).toMatchObject({ id: 'weekly-summary-2026-12-13', at: new Date(2026, 11, 13, 18, 0), title: 'Your week: 1 h 10 min of study', url: '/stats' });
    expect(alert.body).toMatch(/^3 study days · daily goal met on 2 · \+\d+ XP\. A new week starts today\.$/);
  });

  it('on a Sunday is today until its time, then next Sunday', () => {
    const sunday = new Date(2026, 11, 13, 10, 0);
    expect(weeklySummaryAlert(studyData(), at(18), sunday)[0].id).toBe('weekly-summary-2026-12-13');
    expect(weeklySummaryAlert(studyData(), at(9), sunday)[0].id).toBe('weekly-summary-2026-12-20');
  });

  it('says so when there was no study, and nothing when off', () => {
    expect(weeklySummaryAlert(studyData(), at(18), NOW)[0].title).toBe('No study last week');
    expect(weeklySummaryAlert(studyData(), { ...at(18), enabled: false }, NOW)).toEqual([]);
  });
});

describe('recall me reminders', () => {
  const now = new Date(2026, 11, 7, 10, 0, 0);
  const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();

  it('reminds about one card with its question, opening just that card', () => {
    const alerts = recallAlerts([{ id: 'c1', deckId: 'd1', front: 'What is  ATP?', recallAt: at(5) }], now);
    expect(alerts).toEqual([
      {
        id: `recall-card-${now.getTime() + 5 * 60_000}`,
        at: new Date(now.getTime() + 5 * 60_000),
        title: 'Time to recall',
        body: 'What is ATP?',
        url: '/study/d1?cards=c1',
      },
    ]);
    expect(kindOf(alerts[0].id)).toBe('recallCards');
  });

  it('shares one reminder between cards due the same minute, and skips times gone by', () => {
    const alerts = recallAlerts(
      [
        { id: 'c1', deckId: 'd1', front: 'A', recallAt: at(24 * 60 + 1 / 3) },
        { id: 'c2', deckId: 'd2', front: 'B', recallAt: at(24 * 60 + 2 / 3) },
        { id: 'c3', deckId: 'd1', front: 'C', recallAt: at(-1) },
        { id: 'c4', deckId: 'd1', front: 'D', recallAt: at(10) },
      ],
      now,
    );
    expect(alerts.map((a) => [a.title, a.url])).toEqual([
      ['Time to recall', '/study/d1?cards=c4'],
      ['2 cards to recall', '/revise?recall=1'],
    ]);
  });
});
