import { calendarPrompt, plannedDraft, plannedRevision, REMINDER_PROMPT_EXAMPLES, revisionWords, type PlannedReminder } from '../calendar-plan';

const exam: PlannedReminder = {
  kind: 'exam',
  title: 'Chemistry exam',
  details: '',
  day: '2026-12-20',
  minute: 9 * 60,
  repeat: 'none',
  repeatDays: [],
  untilDay: null,
  alertMinutes: 1440,
  link: null,
  revisionDaysBefore: [7, 3, 1],
  revisionMinute: null,
};

describe('the ChatGPT / Claude prompt', () => {
  it('asks the AI app to use StudyMeAI, with the time zone, and ends each request with a full stop', () => {
    expect(calendarPrompt('  Remind me to study Biology tomorrow at 5pm ', 'Asia/Kolkata')).toBe(
      'Using StudyMeAI, put this on my StudyMe calendar: Remind me to study Biology tomorrow at 5pm. My time zone is Asia/Kolkata. ' +
        'If a reminder is about one of my decks, notes or learning paths, make it open that. Then tell me what you added.',
    );
    expect(calendarPrompt('My exam is on Friday!', null)).toMatch(/calendar: My exam is on Friday! If a reminder/);
    expect(calendarPrompt('', null)).toContain('[what to remind you of].');
  });

  it('has examples that each say when', () => {
    for (const ex of REMINDER_PROMPT_EXAMPLES) expect(ex.request).toMatch(/\d{1,2}:\d{2}/);
  });
});

describe('a planned exam', () => {
  it('saves as a draft, with its revision days from today on at the default time', () => {
    const draft = plannedDraft(exam);
    expect(draft).not.toHaveProperty('revisionDaysBefore');
    expect(draft).toMatchObject({ kind: 'exam', day: '2026-12-20', alertMinutes: 1440 });
    expect(plannedRevision(exam, '2026-12-15')).toEqual({ days: ['2026-12-17', '2026-12-19'], minute: 17 * 60 });
    expect(plannedRevision({ ...exam, kind: 'reminder' }, '2026-12-01').days).toEqual([]);
    expect(revisionWords(['2026-12-17', '2026-12-19'], 18 * 60)).toBe('Revise on Dec 17 and Dec 19 at 6:00 pm');
    expect(revisionWords(['2026-12-13', '2026-12-17', '2026-12-19'], 17 * 60)).toBe('Revise on Dec 13, Dec 17 and Dec 19 at 5:00 pm');
    expect(revisionWords([], 17 * 60)).toBe('');
  });
});
