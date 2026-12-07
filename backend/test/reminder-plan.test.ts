import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkPlanned, minuteOf } from '../src/ai/reminder-actions.ts';
import type { ModelRequest } from '../src/ai/model.ts';
import { createTestServer } from './helpers.ts';

// StudyMe AI turning "remind me to…" into reminders for the Calendar (plan_reminders).

let answer = '';
const asked: ModelRequest[] = [];

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer(
    { OPENROUTER_API_KEY: 'test-key', AI_MODEL: 'smart-model', AI_FAST_MODEL: 'fast-model' },
    {
      aiModel: async (request) => {
        asked.push(request);
        return answer;
      },
    },
  );
});
afterAll(() => server.close());

const post = (cookie: string, body: unknown) =>
  server.request('/api/ai/plan_reminders', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

const THINGS = [
  { kind: 'deck', id: 'deck-bio', title: 'Biology' },
  { kind: 'note', id: 'note-acids', title: 'Acids and bases' },
] as const;
const INPUT = { request: 'x', today: '2026-12-07', things: [...THINGS] };

describe('checking a planned reminder', () => {
  it('reads times, weekdays, links and revision days, and drops what cannot be used', () => {
    expect(minuteOf('7:05')).toBe(425);
    expect(minuteOf('24:00')).toBeNull();
    expect(
      checkPlanned(
        { title: ' Study Biology ', date: '2026-12-08', time: '17:00', repeat: 'weekly', weekdays: ['Mon', 'thursday', 'Funday'], until: '2026-12-01', opens: { ref: 1 } },
        INPUT,
      ),
    ).toEqual({
      kind: 'reminder',
      title: 'Study Biology',
      details: '',
      day: '2026-12-08',
      minute: 17 * 60,
      repeat: 'weekly',
      repeatDays: [1, 4],
      untilDay: null, // before the first day
      alertMinutes: 0,
      link: { kind: 'deck', id: 'deck-bio', title: 'Biology' },
      revisionDaysBefore: [],
      revisionMinute: null,
    });
    expect(
      checkPlanned(
        { kind: 'exam', title: 'Chemistry exam', date: '2026-12-20', time: null, repeat: 'daily', opens: { ref: 9 }, revision_days_before: [1, 7, 3, 3, 90], revision_time: '18:30' },
        INPUT,
      ),
    ).toMatchObject({ repeat: 'none', minute: null, alertMinutes: 1440, link: null, revisionDaysBefore: [7, 3, 1], revisionMinute: 18 * 60 + 30 });
    expect(checkPlanned({ title: 'Due cards', date: '2026-12-07', opens: { kind: 'due_flashcards' }, no_notification: true }, INPUT)).toMatchObject({
      link: { kind: 'due', id: null, title: '' },
      alertMinutes: null,
    });
    // Revision days are for exams only; an alert past a week falls back to the default.
    expect(checkPlanned({ title: 'Read', date: '2026-12-09', revision_days_before: [1], remind_minutes_before: 20000 }, INPUT)).toMatchObject({
      revisionDaysBefore: [],
      alertMinutes: 0,
    });
    expect(checkPlanned({ title: 'Past', date: '2026-12-06' }, INPUT)).toBeNull();
    expect(checkPlanned({ title: 'Bad day', date: '2026-02-30' }, INPUT)).toBeNull();
    expect(checkPlanned({ title: '', date: '2026-12-09' }, INPUT)).toBeNull();
    // A repeating one that started before today is fine, until it has ended.
    expect(checkPlanned({ title: 'Gym', date: '2026-12-01', repeat: 'daily' }, INPUT)).not.toBeNull();
    expect(checkPlanned({ title: 'Gym', date: '2026-12-01', repeat: 'daily', until: '2026-12-05' }, INPUT)).toBeNull();
  });
});

describe('plan_reminders', () => {
  it('turns a request into reminders with the fast model, showing it the days and the student\'s things', async () => {
    const { cookie } = await server.signUp('plan-reminders@example.com');
    answer = JSON.stringify({
      reminders: [
        { kind: 'reminder', title: 'Study Biology', date: '2026-12-07', time: '17:00', repeat: 'weekly', weekdays: ['monday', 'wednesday', 'friday'], opens: { ref: 1 } },
        { kind: 'exam', title: 'Chemistry exam', date: '2026-12-18', time: '09:00', opens: { ref: 2 }, revision_days_before: [7, 3, 1], revision_time: '17:00' },
        { kind: 'reminder', title: 'Yesterday', date: '2026-12-06' },
      ],
      message: 'Added your Biology study times and your Chemistry exam with three revision days.',
    });
    const res = await post(cookie, {
      request: 'Study biology Mon Wed Fri at 5pm, and my chemistry exam is on the 18th at 9, help me revise',
      today: '2026-12-07',
      now: 14 * 60 + 5,
      day: '2026-12-10',
      things: THINGS,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reminders: { title: string; link: unknown; revisionDaysBefore: number[] }[]; message: string; dropped: number };
    expect(body.reminders.map((r) => r.title)).toEqual(['Study Biology', 'Chemistry exam']);
    expect(body.reminders[1]).toMatchObject({ link: { kind: 'note', id: 'note-acids', title: 'Acids and bases' }, revisionDaysBefore: [7, 3, 1] });
    expect(body.dropped).toBe(1);
    expect(body.message).toContain('Chemistry exam');

    const request = asked.at(-1)!;
    expect(request.model).toBe('fast-model');
    const prompt = request.messages[1].content;
    expect(prompt).toContain('Mon 2026-12-07 (today)');
    expect(prompt).toContain('Fri 2026-12-18');
    expect(prompt).toContain('The time now: 14:05.');
    expect(prompt).toContain('2026-12-10 open on the calendar');
    expect(prompt).toContain('[1] deck: Biology');
    expect(prompt).toContain('[2] note: Acids and bases');
    // The ids stay on the phone: the AI only sees numbers.
    expect(prompt).not.toContain('deck-bio');
  });

  it('passes on a question when the request is missing something, and turns away a garbled answer', async () => {
    const { cookie } = await server.signUp('plan-reminders-2@example.com');
    answer = '```json\n{"reminders": [], "message": "When is your exam?"}\n```';
    const res = await post(cookie, { request: 'my exam', today: '2026-12-07' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ reminders: [], message: 'When is your exam?', dropped: 0 });

    answer = 'Sure! I added them.';
    expect((await post(cookie, { request: 'remind me tomorrow', today: '2026-12-07' })).status).toBe(502);
    expect((await post(cookie, { request: '', today: '2026-12-07' })).status).toBe(400);
  });
});
