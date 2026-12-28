// Every kind of notification shares the phone's list: each must replace only its own. (jest.mock
// calls are hoisted above the imports.)
import type { SQLiteDatabase } from 'expo-sqlite';
import { AppState } from 'react-native';

import type { StudyData } from '@/data/analytics';
import type { CalendarReminder } from '@/lib/calendar-reminders';
import { DEFAULT_PREFS, type NotificationPrefs } from '@/lib/notifications';
import { notifyAiResult, refreshStudyAlerts } from '@/services/notifications';
import { applySessionAlerts } from '@/services/path-alerts';
import { applyReminder } from '@/services/reminders';
import { calendarReminder } from '@/test-utils/reminders';
import { activity, card, deck, review, studyData } from '@/test-utils/study-data';

const mockScheduled = new Map<string, { content: { title: string; body: string; data?: { url?: string } } }>();
let mockGranted = true;
let mockPrefs: NotificationPrefs = DEFAULT_PREFS;
let mockData: StudyData;
let mockReminders: CalendarReminder[] = [];

jest.mock('expo', () => ({ requireOptionalNativeModule: () => ({}) }));
jest.mock('@/services/notifications-module', () => ({
  loadNotifications: async () => mockNotifications,
}));
jest.mock('@/data/notifications', () => ({ getNotificationPrefs: async () => mockPrefs }));
jest.mock('@/data/analytics', () => ({ loadStudyData: async () => mockData }));
jest.mock('@/data/memories', () => ({ listMemoryItems: async () => [], listMemoryReviews: async () => [] }));
jest.mock('@/data/cards', () => ({ listRecallCards: async () => [] }));
jest.mock('@/data/calendar-reminders', () => ({ listCalendarReminders: async () => mockReminders }));
const mockNotifications = {
  SchedulableTriggerInputTypes: { WEEKLY: 'weekly', DATE: 'date' },
  AndroidImportance: { DEFAULT: 3 },
  getAllScheduledNotificationsAsync: async () => [...mockScheduled.keys()].map((identifier) => ({ identifier })),
  cancelScheduledNotificationAsync: async (id: string) => void mockScheduled.delete(id),
  scheduleNotificationAsync: async (request: { identifier?: string; content: { title: string; body: string } }) => {
    const id = request.identifier ?? `auto-${mockScheduled.size}`;
    mockScheduled.set(id, request);
    return id;
  },
  getPermissionsAsync: async () => ({ granted: mockGranted }),
  requestPermissionsAsync: async () => ({ granted: mockGranted }),
  setNotificationChannelAsync: async () => null,
};

const db = {} as SQLiteDatabase;
const alert = (id: string) => ({ id: `path-session-${id}`, at: new Date(2030, 0, 1, 18), title: 'Learn', body: 'Python', url: '/paths/p1/schedule' });
const keys = () => [...mockScheduled.keys()].sort();

// Wednesday Dec 9, noon. Three days of 30 minutes (the daily goal) before it, today not yet; two
// cards were hard yesterday, so they're due today and every day after until revised.
const NOW = new Date(2026, 11, 9, 12, 0);
const STUDIED = studyData({
  activity: activity(['2026-12-06', 0, 1800], ['2026-12-07', 0, 1800], ['2026-12-08', 4, 1800]),
  reviews: [review('2026-12-08', 'hard', 'c1'), review('2026-12-08', 'hard', 'c2')],
  cards: [card('c1'), card('c2')],
  decks: [deck('d1', 'Biology')],
});

beforeEach(() => {
  mockScheduled.clear();
  mockGranted = true;
  mockPrefs = DEFAULT_PREFS;
  mockData = STUDIED;
  mockReminders = [];
  // Scheduling leaves out what is about to go off, by the clock: keep it at NOW.
  jest.spyOn(Date, 'now').mockReturnValue(NOW.getTime());
});

afterEach(() => jest.restoreAllMocks());

describe('notifications', () => {
  it("changing the study reminder keeps the other kinds, and clears an old reminder's", async () => {
    mockScheduled.set('auto-old-reminder', { content: { title: '', body: '' } });
    mockScheduled.set('streak-saver-2026-12-09', { content: { title: '', body: '' } });
    await applySessionAlerts([alert('a')]);
    await applyReminder({ enabled: true, hour: 18, minute: 0, days: [1, 3] });
    expect(keys()).toEqual(['path-session-a', 'streak-saver-2026-12-09', 'study-reminder-1', 'study-reminder-3']);
    expect(mockScheduled.get('study-reminder-1')!.content.data).toEqual({ url: '/' });

    await applyReminder({ enabled: false, hour: 18, minute: 0, days: [1] });
    expect(keys()).toEqual(['path-session-a', 'streak-saver-2026-12-09']);
  });

  it('session alerts replace only their own, cancelling ones no longer wanted', async () => {
    await applyReminder({ enabled: true, hour: 18, minute: 0, days: [2] });
    await applySessionAlerts([alert('a'), alert('b')]);
    await applySessionAlerts([alert('b'), alert('c')]);
    expect(keys()).toEqual(['path-session-b', 'path-session-c', 'study-reminder-2']);
    expect(mockScheduled.get('path-session-c')!.content.data).toEqual({ url: '/paths/p1/schedule' });
    await applySessionAlerts([]);
    expect(keys()).toEqual(['study-reminder-2']);
  });

  it('leaves alone one about to go off: not scheduled now, nor cancelled if it was', async () => {
    const soon = { ...alert('a'), at: new Date(NOW.getTime() + 2_000) };
    const later = { ...alert('b'), at: new Date(NOW.getTime() + 60_000) };
    await applySessionAlerts([soon, later]);
    expect(keys()).toEqual(['path-session-b']);

    mockScheduled.set('path-session-a', { content: { title: 'Learn', body: 'Python' } });
    await applySessionAlerts([soon, later]);
    expect(keys()).toEqual(['path-session-a', 'path-session-b']);
  });

  it('says when notifications are not allowed', async () => {
    mockGranted = false;
    expect(await applySessionAlerts([alert('a')])).toBe('denied');
    expect(mockScheduled.size).toBe(0);
  });

  it('plans the streak saver, due reviews and weekly summary from the study history', async () => {
    await applySessionAlerts([alert('a')]);
    expect(await refreshStudyAlerts(db, { now: NOW })).toBe('ok');

    expect(keys()).toEqual([
      // Today's 08:00 has passed; the cards stay due on every day after.
      'due-reviews-2026-12-10',
      'due-reviews-2026-12-11',
      'due-reviews-2026-12-12',
      'due-reviews-2026-12-13',
      'due-reviews-2026-12-14',
      'due-reviews-2026-12-15',
      'path-session-a',
      'streak-saver-2026-12-09',
      'weekly-summary-2026-12-13',
    ]);
    expect(mockScheduled.get('streak-saver-2026-12-09')!.content).toMatchObject({ title: 'Your 3-day streak ends tonight', data: { url: '/' } });
    expect(mockScheduled.get('due-reviews-2026-12-10')!.content).toMatchObject({ title: '2 flashcards are due today', data: { url: '/revise?due=1' } });
  });

  it('turning a kind off cancels only its notifications', async () => {
    await applySessionAlerts([alert('a')]);
    await refreshStudyAlerts(db, { now: NOW });
    mockPrefs = { ...DEFAULT_PREFS, dueReviews: { ...DEFAULT_PREFS.dueReviews, enabled: false } };
    await refreshStudyAlerts(db, { now: NOW });
    expect(keys()).toEqual(['path-session-a', 'streak-saver-2026-12-09', 'weekly-summary-2026-12-13']);

    // Once today's goal is met, tonight's streak saver goes and tomorrow's comes.
    mockData = { ...STUDIED, activity: activity(['2026-12-06', 0, 1800], ['2026-12-07', 0, 1800], ['2026-12-08', 4, 1800], ['2026-12-09', 0, 1800]) };
    await refreshStudyAlerts(db, { now: NOW });
    expect(keys()).toEqual(['path-session-a', 'streak-saver-2026-12-10', 'weekly-summary-2026-12-13']);
  });

  it('plans Calendar reminders as their own kind, and none once they are turned off', async () => {
    mockReminders = [
      calendarReminder({ id: 'r1', day: '2026-12-10', link: { kind: 'deck', id: 'd1', title: 'Biology' } }),
      calendarReminder({ id: 'done', day: '2026-12-10', doneDays: ['2026-12-10'] }),
      calendarReminder({ id: 'quiet', day: '2026-12-10', alertMinutes: null }),
    ];
    const calendarKeys = () => keys().filter((k) => k.startsWith('calendar-reminder-'));
    await applySessionAlerts([alert('a')]);
    await refreshStudyAlerts(db, { now: NOW });

    expect(calendarKeys()).toEqual(['calendar-reminder-r1-2026-12-10']);
    expect(mockScheduled.get('calendar-reminder-r1-2026-12-10')!.content).toMatchObject({
      title: 'Study Biology',
      // Worded for when it shows: on the day itself.
      body: 'Today 5:00 pm · Biology',
      data: { url: '/study/d1' },
    });

    mockPrefs = { ...DEFAULT_PREFS, calendarReminders: false };
    await refreshStudyAlerts(db, { now: NOW });
    expect(calendarKeys()).toEqual([]);
    expect(keys()).toContain('path-session-a');
  });

  it('schedules nothing without permission, and asks for none', async () => {
    mockGranted = false;
    const ask = jest.spyOn(mockNotifications, 'requestPermissionsAsync');
    expect(await refreshStudyAlerts(db, { now: NOW })).toBe('denied');
    expect(mockScheduled.size).toBe(0);
    expect(ask).not.toHaveBeenCalled();
  });

  it('says AI work is ready only while the app is in the background, and when wanted', async () => {
    const ready = { id: 'ai-results-plan-1', title: 'Your roadmap is ready', body: 'Python', url: '/paths/new' };
    // The test setup's AppState has no state of its own: set what the phone would say.
    const before = Object.getOwnPropertyDescriptor(AppState, 'currentState');
    const setState = (value: string) => Object.defineProperty(AppState, 'currentState', { value, configurable: true, writable: true });
    setState('active');
    await notifyAiResult(db, ready);
    expect(mockScheduled.size).toBe(0);

    setState('background');
    await notifyAiResult(db, ready);
    expect(keys()).toEqual(['ai-results-plan-1']);
    expect(mockScheduled.get('ai-results-plan-1')!.content.data).toEqual({ url: '/paths/new' });

    mockScheduled.clear();
    mockPrefs = { ...DEFAULT_PREFS, aiResults: false };
    await notifyAiResult(db, ready);
    expect(mockScheduled.size).toBe(0);
    if (before) Object.defineProperty(AppState, 'currentState', before);
  });
});
