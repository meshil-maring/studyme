import { inboxItems, unseen, type InboxInput } from '@/lib/inbox';
import type { PathSession } from '@/lib/paths';
import { calendarReminder } from '@/test-utils/reminders';
import { activity, card, deck, review, studyData } from '@/test-utils/study-data';

// Wednesday, December 9 2026, at noon.
const NOW = new Date(2026, 11, 9, 12, 0);

const input = (over: Partial<InboxInput> = {}): InboxInput => ({
  data: studyData(),
  memories: null,
  sessions: [],
  paths: [],
  topicTitle: () => null,
  plan: null,
  questions: [],
  ...over,
});

const session = (id: string, startMinute: number, extra: Partial<PathSession> = {}): PathSession => ({
  id,
  pathId: 'p1',
  nodeId: 'n1',
  kind: 'practice',
  day: '2026-12-09',
  startMinute,
  minutes: 60,
  status: 'planned',
  replacesId: null,
  edited: false,
  seconds: 0,
  doneAt: null,
  createdAt: '',
  updatedAt: '',
  ...extra,
});

describe('Notifications list', () => {
  it('is empty when nothing is going on', () => {
    expect(inboxItems(input(), NOW)).toEqual([]);
  });

  it('puts first what needs the student today, each opening its screen', () => {
    const items = inboxItems(
      input({
        // A 3-day streak with nothing studied yet today; two cards revised as hard yesterday.
        data: studyData({
          activity: activity(['2026-12-06', 0, 1800], ['2026-12-07', 0, 1800], ['2026-12-08', 2, 1800]),
          reviews: [review('2026-12-08', 'hard', 'c1'), review('2026-12-08', 'hard', 'c2')],
          cards: [card('c1'), card('c2')],
          decks: [deck('d1', 'Biology')],
        }),
        memories: { due: 2, fresh: 3 },
        sessions: [
          session('over', 9 * 60),
          session('now', 11 * 60 + 30),
          session('later', 18 * 60, { kind: 'learn', nodeId: null }),
          session('done', 13 * 60, { status: 'done' }),
        ],
        paths: [
          { id: 'p1', title: 'Python', status: 'active', autoPausedOn: null },
          { id: 'p2', title: 'Spanish', status: 'paused', autoPausedOn: '2026-12-08' },
        ],
        topicTitle: (id) => (id === 'n1' ? 'Loops' : null),
        plan: { id: 4, status: 'ready', title: 'Python for data' },
        questions: [{ id: 7, status: 'failed', tabId: 't1', noteId: 'note1', tabTitle: 'Practice' }],
      }),
      NOW,
    );
    // (The study days also earned badges: those are under Recent.)
    const todays = items.filter((item) => item.group === 'today');
    expect(todays.map((item) => [item.id, item.title, item.href])).toEqual([
      ['plan:4', 'Your roadmap is ready', '/paths/new'],
      ['questions:7', 'Writing more questions didn’t work', '/note-ai?noteId=note1&tabId=t1&only=questions'],
      ['streak:2026-12-09', 'Your 3-day streak ends tonight', '/'],
      ['session:now', 'Now: Practise: Loops', '/paths/p1/topic/n1?sessionId=now'],
      ['session:later', '6:00 pm Learn', '/paths/p1/schedule'],
      ['due:2026-12-09', '2 flashcards due today', '/revise?due=1'],
      ['memories:2026-12-09', '5 Memories questions to answer', '/memories'],
      ['paused:p2:2026-12-08', 'Spanish is paused', '/paths/p2'],
    ]);
    expect(todays.find((item) => item.id === 'session:now')!.detail).toBe('Python · until 12:30 pm');
    expect(todays.find((item) => item.id === 'memories:2026-12-09')!.detail).toBe('2 coming back · 3 new');
  });

  it("lists exams this week, today's calendar reminders not done yet, and Recall me cards that are ready", () => {
    const items = inboxItems(
      input({
        reminders: [
          calendarReminder({ id: 'r1', day: '2026-12-09', link: { kind: 'deck', id: 'd1', title: 'Biology' } }),
          calendarReminder({ id: 'r2', title: 'Read chapter 4', day: '2026-12-09', minute: null }),
          calendarReminder({ id: 'done', day: '2026-12-09', doneDays: ['2026-12-09'] }),
          calendarReminder({ id: 'tomorrow', day: '2026-12-10' }),
          calendarReminder({ id: 'weekly', title: 'Spanish', day: '2026-12-02', repeat: 'weekly' }),
          calendarReminder({ id: 'e1', kind: 'exam', title: 'Physics', day: '2026-12-14', minute: 9 * 60 }),
          calendarReminder({ id: 'far', kind: 'exam', title: 'Chemistry', day: '2026-12-30' }),
        ],
        recallReady: 2,
      }),
      NOW,
    );
    expect(items.map((i) => [i.id, i.title, i.detail, i.href])).toEqual([
      ['exam:e1:2026-12-14', 'Exam in 5 days: Physics', '9:00 am · Plan some revision before it.', '/calendar?day=2026-12-14'],
      ['reminder:r2:2026-12-09', 'Read chapter 4', 'Today', '/calendar?day=2026-12-09'],
      ['reminder:r1:2026-12-09', 'Study Biology', 'Today 5:00 pm · Biology', '/study/d1'],
      ['reminder:weekly:2026-12-09', 'Spanish', 'Today 5:00 pm', '/calendar?day=2026-12-09'],
      ['recall:2026-12-09:2', '2 cards to recall', 'You asked to see them again: they’re ready now.', '/recall'],
    ]);
  });

  it("names today's goal while there is no streak to keep, and the bonus while there is", () => {
    const todays = (data: InboxInput['data']) => inboxItems(input({ data }), NOW).filter((item) => item.group === 'today');
    expect(todays(studyData({ activity: activity(['2026-11-20', 0, 1800]) }))).toEqual([
      expect.objectContaining({ id: 'goal:2026-12-09', title: 'Study 30 minutes today' }),
    ]);
    expect(todays(studyData({ activity: activity(['2026-12-08', 0, 1800], ['2026-12-09', 0, 600]) }))).toEqual([
      expect.objectContaining({ id: 'streak:2026-12-09', title: 'Keep your 1-day streak going', detail: expect.stringMatching(/^Study 20 more minutes today/) }),
    ]);
  });

  it('lists what happened in the last two weeks, newest first', () => {
    // A study day long ago, then three days running that met the goal, then none: the streak was lost.
    const data = studyData({
      activity: activity(['2026-11-01', 0, 1800], ['2026-12-01', 0, 1800], ['2026-12-02', 0, 1800], ['2026-12-03', 0, 1800]),
      wins: [
        { kind: 'missed', id: 's1', pathId: 'p1', day: '2026-12-08' },
        { kind: 'missed', id: 's2', pathId: 'p1', day: '2026-12-08' },
      ],
    });
    const recent = inboxItems(input({ data }), NOW).filter((item) => item.group === 'recent');
    expect(recent.map((item) => [item.day, item.id])).toEqual([
      ['2026-12-08', 'loss:missed:2026-12-08'],
      ['2026-12-04', 'loss:lostStreak:2026-12-04'],
      ['2026-12-03', 'level:3'],
      ['2026-12-03', 'badge:streak-3'],
      ['2026-12-01', 'level:2'],
      ['2026-12-01', 'badge:time-1'],
    ]);
    expect(recent.map((item) => item.title)).toEqual([
      '−10 XP: 2 planned sessions missed',
      '−20 XP: your 3-day streak ended',
      'You reached level 3',
      'Badge earned: 3-day streak',
      'You reached level 2',
      'Badge earned: 1 hour of study',
    ]);
    expect(recent[1].detail).toBe('Friday missed the daily goal.');
  });

  it('says what skipping a step cost, and how to get it back', () => {
    const data = studyData({
      activity: activity(['2026-12-08', 0, 1800]),
      wins: [
        { kind: 'skipped', id: 'a:learn', step: 'learn', pathId: 'p1', day: '2026-12-08' },
        { kind: 'skipped', id: 'a:quiz', step: 'quiz', pathId: 'p1', day: '2026-12-08' },
      ],
    });
    expect(inboxItems(input({ data }), NOW).find((item) => item.id === 'loss:skipped:2026-12-08')).toMatchObject({
      title: '−15 XP: 2 steps skipped',
      detail: 'Do a skipped step after all and its XP comes back.',
      href: '/paths',
    });
  });

  it('tells what has not been seen yet', () => {
    const items = inboxItems(input({ data: studyData({ activity: activity(['2026-12-08', 0, 1800]) }), memories: { due: 1, fresh: 0 } }), NOW);
    expect(items.map((item) => item.id)).toEqual(['streak:2026-12-09', 'memories:2026-12-09', 'badge:first-session']);
    expect(unseen(items, new Set(['streak:2026-12-09', 'badge:first-session'])).map((item) => item.id)).toEqual(['memories:2026-12-09']);
  });
});
