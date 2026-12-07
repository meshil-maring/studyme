import type { SQLiteDatabase } from 'expo-sqlite';

import {
  addCalendarReminder,
  deleteCalendarReminder,
  getCalendarReminder,
  listCalendarReminders,
  listRevisionDays,
  planRevisionDays,
  setReminderDone,
  snoozeReminder,
  updateCalendarReminder,
} from '@/data/calendar-reminders';
import type { ReminderDraft } from '@/lib/calendar-reminders';
import { onRemindersChanged } from '@/lib/reminder-events';
import { createTestDb } from '@/test-utils/test-db';

let db: SQLiteDatabase;

beforeEach(async () => {
  db = await createTestDb();
});

function draft(over: Partial<ReminderDraft> = {}): ReminderDraft {
  return {
    kind: 'reminder',
    title: '  Study Biology ',
    details: '',
    day: '2026-12-07',
    minute: 17 * 60,
    endMinute: null,
    repeat: 'none',
    repeatDays: [],
    untilDay: null,
    alertMinutes: 0,
    link: { kind: 'deck', id: 'deck-1', title: 'Biology' },
    ...over,
  };
}

describe('calendar reminders', () => {
  it('saves a reminder and reads it back', async () => {
    const saved = await addCalendarReminder(db, draft({ repeat: 'weekly', repeatDays: [4, 1, 4], untilDay: '2027-01-31' }));
    expect(saved).toMatchObject({
      kind: 'reminder',
      title: 'Study Biology',
      day: '2026-12-07',
      minute: 1020,
      repeat: 'weekly',
      repeatDays: [1, 4],
      untilDay: '2027-01-31',
      alertMinutes: 0,
      link: { kind: 'deck', id: 'deck-1', title: 'Biology' },
      parentId: null,
      doneDays: [],
      snooze: null,
    });
    expect(await listCalendarReminders(db)).toHaveLength(1);
  });

  it('keeps no weekdays or end for a one-off, and none at all without a link', async () => {
    const saved = await addCalendarReminder(db, draft({ repeatDays: [1], untilDay: '2027-01-01', link: null, minute: null }));
    expect(saved).toMatchObject({ repeatDays: [], untilDay: null, link: null, minute: null });
  });

  it('saves a study session with its end, and changes it', async () => {
    const session = draft({ kind: 'study', title: 'Maths', minute: 9 * 60 + 30, endMinute: 11 * 60, repeat: 'weekly', repeatDays: [1, 2, 3, 4, 5] });
    const saved = await addCalendarReminder(db, session);
    expect(saved).toMatchObject({ kind: 'study', title: 'Maths', minute: 570, endMinute: 660, repeatDays: [1, 2, 3, 4, 5] });
    await updateCalendarReminder(db, saved.id, { ...session, endMinute: 12 * 60 });
    expect(await getCalendarReminder(db, saved.id)).toMatchObject({ kind: 'study', endMinute: 720 });
  });

  it('keeps an end only for a study session, and reads one without an end as a reminder', async () => {
    const reminder = await addCalendarReminder(db, draft({ endMinute: 18 * 60 }));
    expect(reminder.endMinute).toBeNull();
    // E.g. written by an AI app or another device with something missing.
    const broken = await addCalendarReminder(db, draft({ kind: 'study', endMinute: 18 * 60 }));
    await db.runAsync('UPDATE reminders SET end_minute = NULL WHERE id = ?', broken.id);
    expect(await getCalendarReminder(db, broken.id)).toMatchObject({ kind: 'reminder', endMinute: null });
  });

  it('lists all-day reminders before timed ones on the same day', async () => {
    await addCalendarReminder(db, draft({ title: 'Later' }));
    await addCalendarReminder(db, draft({ title: 'All day', minute: null }));
    await addCalendarReminder(db, draft({ title: 'Yesterday', day: '2026-12-06' }));
    expect((await listCalendarReminders(db)).map((r) => r.title)).toEqual(['Yesterday', 'All day', 'Later']);
  });

  it('changes a reminder, keeping its ticked-off days but not a snooze', async () => {
    const { id } = await addCalendarReminder(db, draft({ repeat: 'daily' }));
    await setReminderDone(db, id, '2026-12-07', true, new Date(2026, 11, 7));
    await snoozeReminder(db, id, '2026-12-08', new Date(2026, 11, 8, 17, 10));
    await updateCalendarReminder(db, id, draft({ title: 'Revise Biology', repeat: 'daily', minute: 18 * 60 }));
    expect(await getCalendarReminder(db, id)).toMatchObject({ title: 'Revise Biology', minute: 1080, doneDays: ['2026-12-07'], snooze: null });
  });

  it('ticks days off and back on, ending a snooze of that day', async () => {
    const { id } = await addCalendarReminder(db, draft({ repeat: 'daily' }));
    await snoozeReminder(db, id, '2026-12-07', new Date(2026, 11, 7, 17, 10));
    expect((await getCalendarReminder(db, id))!.snooze).toEqual({ day: '2026-12-07', at: new Date(2026, 11, 7, 17, 10).toISOString() });
    await setReminderDone(db, id, '2026-12-07', true, new Date(2026, 11, 7));
    expect(await getCalendarReminder(db, id)).toMatchObject({ doneDays: ['2026-12-07'], snooze: null });
    await setReminderDone(db, id, '2026-12-07', false, new Date(2026, 11, 7));
    expect((await getCalendarReminder(db, id))!.doneDays).toEqual([]);
  });

  it('plans revision days before an exam, once each, and deletes them with it when asked', async () => {
    const exam = await addCalendarReminder(db, draft({ kind: 'exam', title: 'Biology final', day: '2026-12-14', minute: 9 * 60 }));
    expect(await planRevisionDays(db, exam, ['2026-12-07', '2026-12-11', '2026-12-14'], { minute: 18 * 60, alertMinutes: 0 })).toBe(2);
    expect(await planRevisionDays(db, exam, ['2026-12-11', '2026-12-13'], { minute: 18 * 60, alertMinutes: 0 })).toBe(1);
    const revision = await listRevisionDays(db, exam.id);
    expect(revision.map((r) => [r.day, r.title, r.parentId, r.link?.id])).toEqual([
      ['2026-12-07', 'Revise for Biology final', exam.id, 'deck-1'],
      ['2026-12-11', 'Revise for Biology final', exam.id, 'deck-1'],
      ['2026-12-13', 'Revise for Biology final', exam.id, 'deck-1'],
    ]);

    await deleteCalendarReminder(db, exam.id);
    expect(await listCalendarReminders(db)).toHaveLength(3);
    const again = await addCalendarReminder(db, draft({ kind: 'exam', title: 'Chemistry', day: '2026-12-20' }));
    await planRevisionDays(db, again, ['2026-12-19'], { minute: null, alertMinutes: 0 });
    await deleteCalendarReminder(db, again.id, { revision: true });
    expect((await listCalendarReminders(db)).map((r) => r.title)).toEqual(Array(3).fill('Revise for Biology final'));
  });

  it('reads a row written by an AI app or another version safely', async () => {
    await db.runAsync(
      `INSERT INTO reminders (id, kind, title, day, minute, repeat, repeat_days, alert_minutes, link_kind, done_days, snooze, created_at, updated_at)
       VALUES ('x', 'party', 'Odd', '2026-12-09', 5000, 'yearly', 'oops', -3, 'video', '["2026-12-09", 4]', '{}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
    );
    expect(await getCalendarReminder(db, 'x')).toMatchObject({
      kind: 'reminder',
      minute: null,
      repeat: 'none',
      repeatDays: [],
      alertMinutes: null,
      link: null,
      doneDays: ['2026-12-09'],
      snooze: null,
    });
  });

  it('syncs every change, and tells the app each time', async () => {
    const changed = jest.fn();
    const stop = onRemindersChanged(changed);
    const { id } = await addCalendarReminder(db, draft());
    await setReminderDone(db, id, '2026-12-07', true);
    await deleteCalendarReminder(db, id);
    stop();
    expect(changed).toHaveBeenCalledTimes(3);
    const outbox = await db.getAllAsync<{ table_name: string; row_id: string }>('SELECT table_name, row_id FROM sync_outbox');
    expect(outbox).toEqual([{ table_name: 'reminders', row_id: id }]);
    expect(await getCalendarReminder(db, id)).toBeNull();
  });
});
