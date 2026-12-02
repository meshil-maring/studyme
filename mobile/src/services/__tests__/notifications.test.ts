// The study reminder and learning-path session alerts share the phone's notifications: each must
// replace only its own. (jest.mock calls are hoisted above the imports.)
import { applySessionAlerts } from '@/services/path-alerts';
import { applyReminder } from '@/services/reminders';

const mockScheduled = new Map<string, unknown>();
let mockGranted = true;

jest.mock('expo', () => ({ requireOptionalNativeModule: () => ({}) }));
jest.mock('@/services/notifications-module', () => ({
  loadNotifications: async () => mockNotifications,
}));
const mockNotifications = {
  SchedulableTriggerInputTypes: { WEEKLY: 'weekly', DATE: 'date' },
  AndroidImportance: { DEFAULT: 3 },
  getAllScheduledNotificationsAsync: async () => [...mockScheduled.keys()].map((identifier) => ({ identifier })),
  cancelScheduledNotificationAsync: async (id: string) => void mockScheduled.delete(id),
  scheduleNotificationAsync: async (request: { identifier?: string }) => {
    const id = request.identifier ?? `auto-${mockScheduled.size}`;
    mockScheduled.set(id, request);
    return id;
  },
  getPermissionsAsync: async () => ({ granted: mockGranted }),
  requestPermissionsAsync: async () => ({ granted: mockGranted }),
  setNotificationChannelAsync: async () => null,
};

const alert = (id: string) => ({ id: `path-session-${id}`, at: new Date(2030, 0, 1, 18), title: 'Learn', body: 'Python' });

beforeEach(() => {
  mockScheduled.clear();
  mockGranted = true;
});

describe('notifications', () => {
  it("changing the study reminder keeps session alerts, and clears an old reminder's", async () => {
    mockScheduled.set('auto-old-reminder', {});
    await applySessionAlerts([alert('a')]);
    await applyReminder({ enabled: true, hour: 18, minute: 0, days: [1, 3] });
    expect([...mockScheduled.keys()].sort()).toEqual(['path-session-a', 'study-reminder-1', 'study-reminder-3']);

    await applyReminder({ enabled: false, hour: 18, minute: 0, days: [1] });
    expect([...mockScheduled.keys()]).toEqual(['path-session-a']);
  });

  it('session alerts replace only their own, cancelling ones no longer wanted', async () => {
    await applyReminder({ enabled: true, hour: 18, minute: 0, days: [2] });
    await applySessionAlerts([alert('a'), alert('b')]);
    await applySessionAlerts([alert('b'), alert('c')]);
    expect([...mockScheduled.keys()].sort()).toEqual(['path-session-b', 'path-session-c', 'study-reminder-2']);
    await applySessionAlerts([]);
    expect([...mockScheduled.keys()]).toEqual(['study-reminder-2']);
  });

  it('says when notifications are not allowed', async () => {
    mockGranted = false;
    expect(await applySessionAlerts([alert('a')])).toBe('denied');
    expect(mockScheduled.size).toBe(0);
  });
});
