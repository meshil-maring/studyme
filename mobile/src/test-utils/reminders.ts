// A Calendar reminder for tests (lib/calendar-reminders.ts): "Study Biology" on Monday 7 December
// 2026 at 17:00, reminding at the time. Pass what differs.
import type { CalendarReminder } from '@/lib/calendar-reminders';

export function calendarReminder(over: Partial<CalendarReminder> = {}): CalendarReminder {
  return {
    id: 'r1',
    kind: 'reminder',
    title: 'Study Biology',
    details: '',
    day: '2026-12-07',
    minute: 17 * 60,
    endMinute: null,
    repeat: 'none',
    repeatDays: [],
    untilDay: null,
    alertMinutes: 0,
    link: null,
    parentId: null,
    doneDays: [],
    snooze: null,
    createdBy: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  };
}
