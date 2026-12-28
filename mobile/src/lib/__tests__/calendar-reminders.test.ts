import {
  alertAt,
  alertWords,
  draftProblem,
  fallsOn,
  linkHref,
  MAX_REMINDER_ALERTS,
  nextOccurrence,
  nextRing,
  occurrences,
  openLabel,
  reminderAlerts,
  reminderWords,
  repeatWords,
  revisionDays,
  ringingNow,
  ringKey,
  sessionLength,
  sessionRange,
  sessionsOverlap,
  sessionSpan,
  suggestedTitle,
  tidyDays,
  tidySnooze,
  tidyWeekdays,
  whenWords,
  withDoneDay,
  type CalendarReminder,
  type ReminderDraft,
} from '@/lib/calendar-reminders';
import { clock12 } from '@/lib/path-view';
import { calendarReminder } from '@/test-utils/reminders';

// Monday 7 December 2026, 10:00 local time.
const NOW = new Date(2026, 11, 7, 10, 0);

const reminder = calendarReminder;

describe('occurrences', () => {
  it('has a one-off reminder on its own day only', () => {
    const r = reminder({ day: '2026-12-10' });
    expect(occurrences(r, '2026-12-01', '2026-12-31')).toEqual(['2026-12-10']);
    expect(occurrences(r, '2026-12-11', '2026-12-31')).toEqual([]);
  });

  it('repeats every day from its first day until its last', () => {
    const r = reminder({ day: '2026-12-08', repeat: 'daily', untilDay: '2026-12-11' });
    expect(occurrences(r, '2026-12-01', '2026-12-31')).toEqual(['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
  });

  it('repeats on the chosen weekdays, or on its first day’s weekday', () => {
    // Monday and Thursday.
    const chosen = reminder({ repeat: 'weekly', repeatDays: [1, 4] });
    expect(occurrences(chosen, '2026-12-07', '2026-12-20')).toEqual(['2026-12-07', '2026-12-10', '2026-12-14', '2026-12-17']);
    const same = reminder({ day: '2026-12-09', repeat: 'weekly' });
    expect(occurrences(same, '2026-12-01', '2026-12-31')).toEqual(['2026-12-09', '2026-12-16', '2026-12-23', '2026-12-30']);
  });

  it('repeats monthly on the same date, or the last day of a shorter month', () => {
    const r = reminder({ day: '2026-01-31', repeat: 'monthly' });
    expect(occurrences(r, '2026-02-01', '2026-04-30')).toEqual(['2026-02-28', '2026-03-31', '2026-04-30']);
    expect(fallsOn(r, '2026-02-27')).toBe(false);
  });

  it('finds the next day it falls on', () => {
    expect(nextOccurrence(reminder({ day: '2026-12-01' }), '2026-12-07')).toBeNull();
    expect(nextOccurrence(reminder({ day: '2026-12-01', repeat: 'weekly' }), '2026-12-07')).toBe('2026-12-08');
  });
});

describe('alertAt', () => {
  it('reminds at the time, or some minutes before', () => {
    expect(alertAt(reminder(), '2026-12-07')).toEqual(new Date(2026, 11, 7, 17, 0));
    expect(alertAt(reminder({ alertMinutes: 30 }), '2026-12-07')).toEqual(new Date(2026, 11, 7, 16, 30));
    expect(alertAt(reminder({ alertMinutes: null }), '2026-12-07')).toBeNull();
  });

  it('reminds all-day ones in the morning, on the day or days before', () => {
    expect(alertAt(reminder({ minute: null }), '2026-12-10')).toEqual(new Date(2026, 11, 10, 9, 0));
    expect(alertAt(reminder({ minute: null, alertMinutes: 24 * 60 }), '2026-12-10')).toEqual(new Date(2026, 11, 9, 9, 0));
    expect(alertAt(reminder({ minute: 8 * 60, alertMinutes: 24 * 60 + 15 }), '2026-12-10')).toEqual(new Date(2026, 11, 9, 7, 45));
  });
});

describe('reminderAlerts', () => {
  it('plans each day still to come that isn’t done, soonest first, opening what it’s about', () => {
    const r = reminder({
      repeat: 'daily',
      untilDay: '2026-12-10',
      doneDays: ['2026-12-08'],
      link: { kind: 'deck', id: 'deck-1', title: 'Biology' },
    });
    const alerts = reminderAlerts([r], NOW);
    expect(alerts.map((a) => a.id)).toEqual([
      'calendar-reminder-r1-2026-12-07',
      'calendar-reminder-r1-2026-12-09',
      'calendar-reminder-r1-2026-12-10',
    ]);
    expect(alerts[0]).toMatchObject({ title: 'Study Biology', body: 'Today 5:00 pm · Biology', url: '/study/deck-1' });
  });

  it('leaves out times that have passed, those too far ahead and reminders that don’t remind', () => {
    const passed = reminder({ id: 'a', minute: 9 * 60 });
    const far = reminder({ id: 'b', day: '2026-12-30' });
    const quiet = reminder({ id: 'c', alertMinutes: null });
    expect(reminderAlerts([passed, far, quiet], NOW)).toEqual([]);
  });

  it('counts a reminder a week ahead of a day just past the window', () => {
    const exam = reminder({ kind: 'exam', title: 'Chemistry', day: '2026-12-25', minute: null, alertMinutes: 7 * 24 * 60 });
    const [alert] = reminderAlerts([exam], NOW);
    expect(alert.at).toEqual(new Date(2026, 11, 18, 9, 0));
    expect(alert.title).toBe('Exam in 7 days: Chemistry');
    expect(alert.url).toBe('/calendar?day=2026-12-25');
  });

  it('moves a snoozed day’s reminder to its new time', () => {
    const r = reminder({ minute: 9 * 60, snooze: { day: '2026-12-07', at: new Date(2026, 11, 7, 10, 10).toISOString() } });
    const alerts = reminderAlerts([r], NOW);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].at).toEqual(new Date(2026, 11, 7, 10, 10));
  });

  it('keeps at most MAX_REMINDER_ALERTS', () => {
    const many = reminder({ repeat: 'daily', minute: 23 * 60 });
    const twice = reminder({ id: 'r2', repeat: 'daily', minute: 22 * 60 });
    expect(reminderAlerts([many, twice], NOW)).toHaveLength(MAX_REMINDER_ALERTS);
  });
});

describe('reminderWords', () => {
  it('says when an exam is, and wishes luck on the day', () => {
    const exam = reminder({ kind: 'exam', title: 'Physics', day: '2026-12-08', minute: 9 * 60 });
    expect(reminderWords(exam, '2026-12-08', NOW)).toEqual({ title: 'Exam tomorrow: Physics', body: '9:00 am · Plan some revision before it.' });
    expect(reminderWords(exam, '2026-12-08', new Date(2026, 11, 8, 8, 0)).body).toBe('9:00 am · Good luck!');
    const linked = { ...exam, link: { kind: 'folder' as const, id: 'f1', title: 'Physics notes' } };
    expect(reminderWords(linked, '2026-12-08', NOW).body).toBe('9:00 am · Revise: Physics notes');
  });

  it('describes a day from now', () => {
    expect(whenWords(reminder(), '2026-12-08', NOW)).toBe('Tomorrow 5:00 pm');
    expect(whenWords(reminder({ minute: null }), '2026-12-07', NOW)).toBe('Today');
  });
});

describe('ringingNow', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 7, h, m);

  it('rings once its time has come, until it is done or a while has passed', () => {
    const r = reminder({ minute: 9 * 60 + 30 });
    expect(ringingNow([r], at(9, 0))).toEqual([]);
    expect(ringingNow([r], NOW).map((x) => x.day)).toEqual(['2026-12-07']);
    expect(ringingNow([{ ...r, doneDays: ['2026-12-07'] }], NOW)).toEqual([]);
    expect(ringingNow([r], at(22, 0))).toEqual([]);
  });

  it('rings again at the time it was snoozed to', () => {
    const snoozed = reminder({ minute: 9 * 60, snooze: { day: '2026-12-07', at: at(10, 10).toISOString() } });
    expect(ringingNow([snoozed], NOW)).toEqual([]);
    const later = ringingNow([snoozed], at(10, 11));
    expect(later).toHaveLength(1);
    // A new time is a new ring.
    expect(ringKey(later[0])).not.toBe(ringKey({ ...later[0], at: at(9, 0) }));
  });

  it('finds the next time something rings', () => {
    expect(nextRing([reminder()], NOW)).toEqual(at(17, 0));
    expect(nextRing([reminder({ alertMinutes: null })], NOW)).toBeNull();
  });
});

describe('revision days', () => {
  it('picks the chosen days before the exam, from today on', () => {
    expect(revisionDays('2026-12-14', [14, 7, 3, 1], '2026-12-07')).toEqual(['2026-12-07', '2026-12-11', '2026-12-13']);
    expect(revisionDays('2026-12-08', [1, 1], '2026-12-07')).toEqual(['2026-12-07']);
  });
});

describe('words', () => {
  it('says how a reminder repeats', () => {
    expect(repeatWords(reminder())).toBe('');
    expect(repeatWords(reminder({ repeat: 'daily' }))).toBe('Every day');
    expect(repeatWords(reminder({ repeat: 'weekly', repeatDays: [1, 2, 3, 4, 5] }))).toBe('Every weekday');
    expect(repeatWords(reminder({ repeat: 'weekly', repeatDays: [0, 4] }))).toBe('Every Thu, Sun');
    expect(repeatWords(reminder({ repeat: 'monthly', day: '2026-12-22' }))).toBe('Every month on the 22nd');
    expect(repeatWords(reminder({ repeat: 'daily', untilDay: '2026-12-08' }))).toBe('Every day until Dec 8');
  });

  it('says when it reminds', () => {
    expect(alertWords(reminder({ alertMinutes: 30 }))).toBe('30 min before');
    expect(alertWords(reminder({ minute: null, alertMinutes: 0 }))).toBe('On the day, 9:00 am');
    expect(alertWords(reminder({ alertMinutes: 45 }))).toBe('45 min before');
    expect(alertWords(reminder({ alertMinutes: null }))).toBe('No reminder');
  });

  it('suggests a title from what it opens', () => {
    expect(suggestedTitle('reminder', { kind: 'deck', id: 'd', title: 'Biology' })).toBe('Study Biology');
    expect(suggestedTitle('reminder', { kind: 'due', id: null, title: 'Flashcards due' })).toBe('Revise due flashcards');
    expect(suggestedTitle('exam', { kind: 'folder', id: 'f', title: 'Chemistry' })).toBe('Chemistry exam');
    expect(linkHref({ kind: 'quiz', id: 'q1', title: 'Cells' })).toBe('/quiz/q1');
  });
});

describe('draftProblem', () => {
  const draft = (over: Partial<ReminderDraft> = {}): ReminderDraft => ({
    kind: 'reminder',
    title: 'Revise',
    details: '',
    day: '2026-12-07',
    minute: 600,
    endMinute: null,
    repeat: 'none',
    repeatDays: [],
    untilDay: null,
    alertMinutes: 0,
    link: null,
    ...over,
  });

  it('needs a title, a day, and an end after the start', () => {
    expect(draftProblem(draft())).toBeNull();
    expect(draftProblem(draft({ title: '  ' }))).toBe('Say what to be reminded of.');
    expect(draftProblem(draft({ kind: 'exam', title: '' }))).toBe('Give the exam a name.');
    expect(draftProblem(draft({ day: '2026-13-01' }))).toBe('Pick a day.');
    expect(draftProblem(draft({ repeat: 'daily', untilDay: '2026-12-01' }))).toBe('It has to end after it starts.');
    expect(draftProblem(draft({ link: { kind: 'deck', id: null, title: '' } }))).toBe('Pick what it opens.');
  });
});

describe('saved values', () => {
  it('reads weekdays, days and a snooze safely', () => {
    expect(tidyWeekdays([5, 1, 1, 9, 'x'])).toEqual([1, 5]);
    expect(tidyWeekdays(null)).toEqual([]);
    expect(tidyDays(['2026-12-09', 'nope', '2026-12-01', '2026-12-09'])).toEqual(['2026-12-01', '2026-12-09']);
    expect(tidySnooze({ day: '2026-12-07', at: '2026-12-07T10:00:00.000Z' })).toEqual({ day: '2026-12-07', at: '2026-12-07T10:00:00.000Z' });
    expect(tidySnooze({ day: '2026-12-07', at: 'later' })).toBeNull();
  });

  it('ticks a day off and forgets ones long past', () => {
    expect(withDoneDay(['2026-01-02', '2026-12-01'], '2026-12-07', true, '2026-12-07')).toEqual(['2026-12-01', '2026-12-07']);
    expect(withDoneDay(['2026-12-01', '2026-12-07'], '2026-12-07', false, '2026-12-07')).toEqual(['2026-12-01']);
  });
});

describe('openLabel', () => {
  it('says what opening a link does', () => {
    expect(openLabel({ kind: 'deck', id: 'd1', title: 'Biology' })).toBe('Study: Biology');
    expect(openLabel({ kind: 'note', id: 'n1', title: 'Cells' })).toBe('Open note: Cells');
    expect(openLabel({ kind: 'due', id: null, title: 'Flashcards due' })).toBe('Revise due flashcards');
    expect(openLabel({ kind: 'memories', id: null, title: 'Memories questions' })).toBe('Open Memories');
  });
});

describe('study sessions', () => {
  // Maths on weekdays from 9:30 am to 11:00 am, opening the Algebra deck. NOW is Monday 10:00.
  const maths = (over: Partial<CalendarReminder> = {}) =>
    reminder({
      id: 'm1',
      kind: 'study',
      title: 'Maths',
      day: '2026-12-08',
      minute: 9 * 60 + 30,
      endMinute: 11 * 60,
      alertMinutes: 0,
      ...over,
    });

  it('reads times the 12-hour way', () => {
    expect(clock12(9 * 60 + 30)).toBe('9:30 am');
    expect(clock12(12 * 60)).toBe('12:00 pm');
    expect(clock12(18 * 60 + 5)).toBe('6:05 pm');
    expect(clock12(0)).toBe('12:00 am');
    expect(sessionRange(9 * 60 + 30, 11 * 60)).toBe('9:30 am – 11:00 am');
    expect(sessionLength(9 * 60 + 30, 11 * 60)).toBe('1 h 30 min');
  });

  it('notifies “It’s time to study” at its start, saying what and when', () => {
    const [alert] = reminderAlerts([maths()], NOW);
    expect(alert).toEqual({
      id: 'calendar-reminder-m1-2026-12-08',
      at: new Date(2026, 11, 8, 9, 30),
      title: 'It’s time to study',
      body: 'Maths 9:30 am – 11:00 am',
      url: '/calendar?day=2026-12-08',
    });
  });

  it('says how soon it starts when it reminds before, and what it opens', () => {
    const r = maths({ alertMinutes: 10, link: { kind: 'deck', id: 'd1', title: 'Algebra' }, details: 'Chapter 4' });
    const [alert] = reminderAlerts([r], NOW);
    expect(alert).toMatchObject({
      at: new Date(2026, 11, 8, 9, 20),
      title: 'Study session in 10 min',
      body: 'Maths 9:30 am – 11:00 am · Algebra · Chapter 4',
      url: '/study/d1',
    });
    expect(reminderWords(r, '2026-12-08', NOW).title).toBe('Study session tomorrow');
    // What it opens isn't said twice when the session is named after it.
    expect(reminderWords(maths({ link: { kind: 'deck', id: 'd1', title: 'maths' } }), '2026-12-08', NOW).body).toBe('Maths 9:30 am – 11:00 am');
  });

  it('waits in the app until the session is over', () => {
    const today = maths({ day: '2026-12-07' });
    expect(ringingNow([today], NOW).map((x) => x.day)).toEqual(['2026-12-07']);
    expect(ringingNow([today], new Date(2026, 11, 7, 11, 0))).toEqual([]);
    // A reminder waits longer.
    expect(ringingNow([reminder({ day: '2026-12-07', minute: 9 * 60 + 30 })], new Date(2026, 11, 7, 11, 0))).toHaveLength(1);
  });

  it('reads its day with its times, and its reminder choices', () => {
    expect(whenWords(maths(), '2026-12-08', NOW)).toBe('Tomorrow 9:30 am – 11:00 am');
    expect(alertWords(maths({ alertMinutes: 0 }))).toBe('At the start');
    expect(alertWords(maths({ alertMinutes: 15 }))).toBe('15 min before');
    expect(sessionSpan(maths())).toEqual({ from: 570, to: 660 });
    expect(sessionSpan(reminder())).toBeNull();
    expect(suggestedTitle('study', { kind: 'deck', id: 'd', title: 'Biology' })).toBe('Biology');
  });

  it('needs what to study, and an end after its start', () => {
    const draft = (over: Partial<ReminderDraft>): ReminderDraft => ({
      kind: 'study',
      title: 'Maths',
      details: '',
      day: '2026-12-08',
      minute: 570,
      endMinute: 660,
      repeat: 'none',
      repeatDays: [],
      untilDay: null,
      alertMinutes: 0,
      link: null,
      ...over,
    });
    expect(draftProblem(draft({}))).toBeNull();
    expect(draftProblem(draft({ endMinute: 24 * 60 }))).toBeNull();
    expect(draftProblem(draft({ title: ' ' }))).toBe('Say what you’ll study.');
    expect(draftProblem(draft({ minute: null }))).toBe('Pick when the session starts.');
    expect(draftProblem(draft({ endMinute: 570 }))).toBe('The session has to end after it starts, on the same day.');
    expect(draftProblem(draft({ endMinute: null }))).toBe('The session has to end after it starts, on the same day.');
  });

  it('tells overlapping sessions from ones that follow on', () => {
    expect(sessionsOverlap({ from: 570, to: 660 }, { from: 600, to: 700 })).toBe(true);
    expect(sessionsOverlap({ from: 570, to: 660 }, { from: 660, to: 720 })).toBe(false);
  });
});
