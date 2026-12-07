import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fallsOn, nextOccurrence, occurrences, revisionDays } from '../src/mcp/reminders.ts';
import type { SyncResponse } from '../src/sync/sync.ts';
import { createTestServer } from './helpers.ts';
import { callTool, connect, registerClient, useServer } from './mcp-client.ts';

// ChatGPT and Claude putting reminders and exams on the student's Calendar.

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer();
  useServer(server);
});
afterAll(() => server.close());

let n = 0;
async function signIn() {
  const clientId = await registerClient('Claude');
  const { cookie } = await server.signUp(`reminders-${++n}@example.com`);
  return { cookie, token: await connect(cookie, clientId) };
}

/** The UTC date `days` from now (the tests use time_zone "UTC"). */
const day = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

async function pull(cookie: string) {
  const res = await server.request('/api/sync', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify({ cursor: 0, changes: [] }) });
  return ((await res.json()) as SyncResponse).changes.filter((c) => c.table === 'reminders');
}

describe('the days a reminder falls on (as in the app)', () => {
  const r = (over: object) => ({ day: '2026-12-07', repeat: 'none' as const, repeatDays: [] as number[], untilDay: null as string | null, ...over });

  it('repeats daily, on weekdays and monthly, up to its last day', () => {
    // 2026-12-07 is a Monday.
    expect(occurrences(r({ repeat: 'weekly', repeatDays: [1, 4] }), '2026-12-07', '2026-12-17')).toEqual(['2026-12-07', '2026-12-10', '2026-12-14', '2026-12-17']);
    expect(occurrences(r({ repeat: 'daily', untilDay: '2026-12-09' }), '2026-12-01', '2026-12-31')).toEqual(['2026-12-07', '2026-12-08', '2026-12-09']);
    // The 31st falls on the last day of shorter months.
    expect(occurrences(r({ day: '2027-01-31', repeat: 'monthly' }), '2027-02-01', '2027-04-30')).toEqual(['2027-02-28', '2027-03-31', '2027-04-30']);
    expect(fallsOn(r({ repeat: 'weekly' }), '2026-12-14')).toBe(true);
    expect(nextOccurrence(r({}), '2026-12-08')).toBeNull();
  });

  it('plans revision days before the exam, from today on', () => {
    expect(revisionDays('2026-12-20', [7, 3, 1, 3], '2026-12-15')).toEqual(['2026-12-17', '2026-12-19']);
  });
});

describe('calendar reminders from AI apps', () => {
  it('adds reminders and an exam with revision days, shaped like the app\'s rows', async () => {
    const { cookie, token } = await signIn();
    const deck = await callTool(token, 'create_deck', { name: 'Biology', cards: [{ front: 'Cell?', back: 'Unit of life' }] });
    const note = await callTool(token, 'create_note', { title: 'Acids and bases', body: 'pH below 7 is acidic.' });

    const added = await callTool(token, 'add_reminders', {
      time_zone: 'UTC',
      reminders: [
        { title: 'Study Biology', date: day(1), time: '17:00', repeat: 'weekly', weekdays: ['monday', 'thursday'], opens: { kind: 'deck', name: 'biology' } },
        {
          kind: 'exam',
          title: 'Chemistry exam',
          details: 'Chapters 3 to 5',
          date: day(10),
          time: '09:00',
          opens: { kind: 'note', id: note.data.noteId },
          revision_days_before: [7, 3, 1, 20],
          revision_time: '18:30',
        },
        { title: 'Revise due flashcards', date: day(0), time: '20:30', repeat: 'daily', remind_minutes_before: null, opens: { kind: 'due_flashcards' } },
      ],
    });
    expect(added.isError, added.text).toBe(false);
    expect(added.data.today).toBe(day(0));
    expect(added.data.revisionDaysPlanned).toBe(3); // 20 days before has passed
    const [study, exam, due] = added.data.added;
    expect(study).toMatchObject({
      kind: 'reminder',
      title: 'Study Biology',
      time: '17:00',
      repeat: 'weekly',
      weekdays: ['monday', 'thursday'],
      until: null,
      remindMinutesBefore: 0,
      opens: { kind: 'deck', id: deck.data.deckId, name: 'Biology' },
      createdBy: 'Claude',
    });
    expect(exam).toMatchObject({ kind: 'exam', date: day(10), time: '09:00', remindMinutesBefore: 1440, details: 'Chapters 3 to 5' });
    expect(exam.revisionDays.map((r: { date: string }) => r.date)).toEqual([day(3), day(7), day(9)]);
    expect(exam.revisionDays[0].time).toBe('18:30');
    expect(due).toMatchObject({ repeat: 'daily', remindMinutesBefore: null, opens: { kind: 'due_flashcards' }, next: day(0) });
    expect(added.data.open.web).toMatch(/\/calendar\?day=\d{4}-\d{2}-\d{2}$/);

    // Sent again (a retry), nothing is added twice.
    const again = await callTool(token, 'add_reminders', { time_zone: 'UTC', reminders: [{ title: 'study biology', date: day(1), time: '17:00', repeat: 'weekly' }] });
    expect(again.data.added).toEqual([]);
    expect(again.data.alreadyOnCalendar[0].id).toBe(study.id);

    // The app gets them as rows like its own (mobile/src/data/db.ts, reminders).
    const rows = await pull(cookie);
    expect(rows).toHaveLength(6);
    const row = (id: string) => rows.find((c) => c.id === id)!.data;
    expect(row(study.id)).toEqual({
      id: study.id,
      kind: 'reminder',
      title: 'Study Biology',
      details: '',
      day: day(1),
      minute: 17 * 60,
      end_minute: null,
      repeat: 'weekly',
      repeat_days: '[1,4]',
      until_day: null,
      alert_minutes: 0,
      link_kind: 'deck',
      link_id: deck.data.deckId,
      link_title: 'Biology',
      parent_id: null,
      done_days: '[]',
      snooze: null,
      created_by: 'Claude',
      created_at: expect.any(String),
      updated_at: expect.any(String),
      deleted_at: null,
    });
    expect(row(due.id)).toMatchObject({ link_kind: 'due', link_id: null, link_title: '', alert_minutes: null });
    const revision = rows.filter((c) => c.data.parent_id === exam.id).map((c) => c.data);
    expect(revision).toHaveLength(3);
    for (const r of revision) {
      expect(r).toMatchObject({ kind: 'reminder', title: 'Revise for Chemistry exam', minute: 18 * 60 + 30, alert_minutes: 0, link_kind: 'note', link_id: note.data.noteId, link_title: 'Acids and bases' });
    }
  });

  it('lists what is coming, or the days in a range, and reads rows the app wrote', async () => {
    const { cookie, token } = await signIn();
    // A reminder made in the app, arriving by sync.
    const now = new Date().toISOString();
    await server.request('/api/sync', {
      method: 'POST',
      headers: { Cookie: cookie },
      body: JSON.stringify({
        cursor: 0,
        changes: [
          {
            table: 'reminders',
            id: 'from-the-app',
            modifiedAt: now,
            data: { id: 'from-the-app', kind: 'reminder', title: 'Read chapter 2', details: '', day: day(2), minute: null, repeat: 'none', repeat_days: '[]', until_day: null, alert_minutes: 0, link_kind: null, link_id: null, link_title: '', parent_id: null, done_days: '[]', snooze: null, created_by: null, created_at: now, updated_at: now, deleted_at: null },
          },
          {
            table: 'reminders',
            id: 'long-ago',
            modifiedAt: now,
            data: { id: 'long-ago', kind: 'reminder', title: 'Old one', details: '', day: day(-30), minute: 600, repeat: 'none', repeat_days: '[]', until_day: null, alert_minutes: 0, link_kind: null, link_id: null, link_title: '', parent_id: null, done_days: '[]', snooze: null, created_by: null, created_at: now, updated_at: now, deleted_at: null },
          },
        ],
      }),
    });
    await callTool(token, 'add_reminders', { time_zone: 'UTC', reminders: [{ title: 'Gym', date: day(0), time: '07:00', repeat: 'daily', until: day(3) }] });

    const coming = (await callTool(token, 'list_reminders', {})).data;
    expect(coming.timeZone).toBe('UTC'); // remembered from add_reminders
    expect(coming.reminders.map((r: { title: string }) => r.title)).toEqual(['Gym', 'Read chapter 2']);
    expect(coming.reminders[1]).toMatchObject({ id: 'from-the-app', time: null, next: day(2) });
    expect(coming.reminders[1].createdBy).toBeUndefined();

    const range = (await callTool(token, 'list_reminders', { from: day(1), to: day(5) })).data;
    expect(range.reminders.find((r: { title: string }) => r.title === 'Gym').days).toEqual([day(1), day(2), day(3)]);

    const all = (await callTool(token, 'list_reminders', { include_past: true })).data;
    expect(all.reminders.map((r: { title: string }) => r.title)).toContain('Old one');

    const backwards = await callTool(token, 'list_reminders', { from: day(5), to: day(1) });
    expect(backwards.isError).toBe(true);
  });

  it('moves an exam with its revision days, ticks days off, and deletes an exam with its revision days', async () => {
    const { cookie, token } = await signIn();
    const added = await callTool(token, 'add_reminders', {
      time_zone: 'UTC',
      reminders: [
        { kind: 'exam', title: 'Physics exam', date: day(10), revision_days_before: [7, 3, 1] },
        { title: 'Revise vectors', date: day(0), time: '18:00', repeat: 'daily' },
      ],
    });
    const [exam, daily] = added.data.added;
    expect(exam.time).toBeNull(); // all day

    // Moved without revision days: they stay, and the AI is told.
    const moved = await callTool(token, 'update_reminders', { reminders: [{ reminder_id: exam.id, date: day(12) }] });
    expect(moved.data.notes[0]).toContain('revision_days_before');

    const replanned = await callTool(token, 'update_reminders', {
      reminders: [{ reminder_id: exam.id, title: 'Physics final', time: '10:00', revision_days_before: [2, 1], revision_time: '16:00' }],
    });
    expect(replanned.isError, replanned.text).toBe(false);
    expect(replanned.data.updated[0]).toMatchObject({ title: 'Physics final', date: day(12), time: '10:00' });
    expect(replanned.data).toMatchObject({ revisionDaysAdded: 2, revisionDaysRemoved: 3 });
    const plans = (await callTool(token, 'list_reminders', {})).data.reminders.filter((r: { revisionFor?: string }) => r.revisionFor === exam.id);
    expect(plans.map((r: { date: string; time: string; title: string }) => [r.date, r.time, r.title])).toEqual([
      [day(10), '16:00', 'Revise for Physics final'],
      [day(11), '16:00', 'Revise for Physics final'],
    ]);

    const ticked = await callTool(token, 'update_reminders', {
      reminders: [{ reminder_id: daily.id, done_on: [day(0), day(1)], time: null, opens: { kind: 'memories' }, remind_minutes_before: 1440 }],
    });
    expect(ticked.data.updated[0]).toMatchObject({ doneDays: [day(0), day(1)], time: null, opens: { kind: 'memories' }, remindMinutesBefore: 1440 });
    const untick = await callTool(token, 'update_reminders', { reminders: [{ reminder_id: daily.id, not_done_on: [day(1)] }] });
    expect(untick.data.updated[0]).toMatchObject({ doneDays: [day(0)], repeat: 'daily' });
    const notOn = await callTool(token, 'update_reminders', { reminders: [{ reminder_id: daily.id, done_on: [day(-1)] }] });
    expect(notOn.isError).toBe(true);
    expect(notOn.text).toContain(`not on ${day(-1)}`);

    const deleted = await callTool(token, 'delete_reminders', { reminder_ids: [exam.id] });
    expect(deleted.data).toEqual({ deleted: ['Physics final'], revisionDaysDeleted: 2 });
    expect((await callTool(token, 'list_reminders', { include_past: true })).data.reminders.map((r: { id: string }) => r.id)).toEqual([daily.id]);
    const tombstones = (await pull(cookie)).filter((c) => c.data.deleted_at !== null);
    expect(tombstones).toHaveLength(6); // the exam, its 2 revision days, and the 3 planned away earlier

    const unknown = await callTool(token, 'delete_reminders', { reminder_ids: [exam.id] });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('list_reminders');
  });

  it('adds study sessions from one time to another, and keeps them study sessions when they change', async () => {
    const { cookie, token } = await signIn();
    const added = await callTool(token, 'add_reminders', {
      time_zone: 'UTC',
      reminders: [
        { kind: 'study_session', title: 'Maths', date: day(1), time: '09:30', end_time: '11:00', repeat: 'weekly', weekdays: ['monday', 'wednesday'] },
        { kind: 'study_session', title: 'Physics', date: day(1), time: '23:00', end_time: '24:00', remind_minutes_before: 10 },
      ],
    });
    expect(added.isError, added.text).toBe(false);
    const [maths, physics] = added.data.added;
    expect(maths).toMatchObject({ kind: 'study_session', title: 'Maths', time: '09:30', endTime: '11:00', remindMinutesBefore: 0 });
    expect(physics).toMatchObject({ kind: 'study_session', time: '23:00', endTime: '24:00', remindMinutesBefore: 10 });

    // The app gets them as its own study sessions (mobile/src/data/db.ts v28).
    const row = (await pull(cookie)).find((c) => c.id === maths.id)!.data;
    expect(row).toMatchObject({ kind: 'study', minute: 9 * 60 + 30, end_minute: 11 * 60, repeat_days: '[1,3]' });

    // Moved, it keeps its length; renamed, it stays a study session.
    const moved = await callTool(token, 'update_reminders', { reminders: [{ reminder_id: maths.id, time: '10:00', title: 'Algebra' }] });
    expect(moved.isError, moved.text).toBe(false);
    expect(moved.data.updated[0]).toMatchObject({ kind: 'study_session', title: 'Algebra', time: '10:00', endTime: '11:30' });
    const ended = await callTool(token, 'update_reminders', { reminders: [{ reminder_id: maths.id, end_time: '12:00' }] });
    expect(ended.data.updated[0]).toMatchObject({ time: '10:00', endTime: '12:00' });
    expect((await pull(cookie)).find((c) => c.id === maths.id)!.data).toMatchObject({ kind: 'study', end_minute: 12 * 60 });

    const listed = (await callTool(token, 'list_reminders', {})).data.reminders;
    expect(listed.map((r: { kind: string }) => r.kind)).toEqual(['study_session', 'study_session']);
  });

  it('explains what a study session needs', async () => {
    const { token } = await signIn();
    const add = (reminder: Record<string, unknown>) => callTool(token, 'add_reminders', { time_zone: 'UTC', reminders: [{ kind: 'study_session', title: 'Maths', date: day(1), ...reminder }] });
    expect((await add({ end_time: '11:00' })).text).toContain('needs a time');
    expect((await add({ time: '09:30' })).text).toContain('end_time has to be after time');
    expect((await add({ time: '11:00', end_time: '09:30' })).text).toContain('end_time has to be after time');

    const reminder = (await callTool(token, 'add_reminders', { time_zone: 'UTC', reminders: [{ title: 'Read', date: day(1), time: '17:00' }] })).data.added[0];
    const wrong = await callTool(token, 'update_reminders', { reminders: [{ reminder_id: reminder.id, end_time: '18:00' }] });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain('not a study session');
  });

  it('explains what to fix: a past date, an exam that repeats, revision for a reminder, an unknown deck', async () => {
    const { token } = await signIn();
    await callTool(token, 'create_deck', { name: 'Chemistry', cards: [{ front: 'H2O?', back: 'Water' }] });
    const add = (reminder: Record<string, unknown>) => callTool(token, 'add_reminders', { time_zone: 'UTC', reminders: [reminder] });

    const past = await add({ title: 'Old', date: day(-400) });
    expect(past.isError).toBe(true);
    expect(past.text).toContain('the year');
    expect((await add({ kind: 'exam', title: 'Exam', date: day(5), repeat: 'weekly' })).text).toContain('An exam is on one day');
    expect((await add({ title: 'Read', date: day(5), revision_days_before: [1] })).text).toContain('for exams');
    expect((await add({ title: 'Ends early', date: day(5), repeat: 'daily', until: day(4) })).text).toContain('before the first day');
    const deck = await add({ title: 'Study', date: day(1), opens: { kind: 'deck', name: 'Biology' } });
    expect(deck.isError).toBe(true);
    expect(deck.text).toContain('Chemistry');
    expect((await add({ title: 'Study', date: day(1), opens: { kind: 'deck' } })).text).toContain('id or name');
    expect((await callTool(token, 'add_reminders', { time_zone: 'Mars/Base', reminders: [{ title: 'x', date: day(1) }] })).text).toContain('not a time zone');

    // Nothing was saved by the failed calls.
    expect((await callTool(token, 'list_reminders', { include_past: true })).data.reminders).toEqual([]);
  });
});
