import {
  ALL_FILTERS,
  calendarAgenda,
  dayMarks,
  examsAhead,
  monthCells,
  monthRange,
  savedFilters,
  shownKinds,
  tidyFilters,
  type CalendarSource,
} from '@/lib/calendar';
import type { PathSession } from '@/lib/paths';
import { calendarReminder } from '@/test-utils/reminders';

// Monday 7 December 2026, 10:00 local time.
const NOW = new Date(2026, 11, 7, 10, 0);

const reminder = calendarReminder;

function session(over: Partial<PathSession> = {}): PathSession {
  return {
    id: 's1',
    pathId: 'p1',
    nodeId: 'n1',
    kind: 'learn',
    day: '2026-12-07',
    startMinute: 19 * 60,
    minutes: 45,
    status: 'planned',
    replacesId: null,
    edited: false,
    seconds: 0,
    doneAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...over,
  };
}

function source(over: Partial<CalendarSource> = {}): CalendarSource {
  return {
    reminders: [],
    sessions: [],
    pathTitle: () => 'Python for data',
    topicTitle: (id) => (id === 'n1' ? 'Lists' : null),
    recalls: [],
    cardDue: [],
    memoryDue: [],
    memoryFresh: 0,
    studied: new Map(),
    ...over,
  };
}

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();

describe('calendarAgenda', () => {
  it('puts each repeat of a reminder on its day, ticked off where done', () => {
    const r = reminder({ repeat: 'daily', untilDay: '2026-12-09', doneDays: ['2026-12-08'], link: { kind: 'deck', id: 'd1', title: 'Biology' } });
    const days = calendarAgenda(source({ reminders: [r] }), '2026-12-01', '2026-12-31', NOW);
    expect([...days.keys()]).toEqual(['2026-12-07', '2026-12-08', '2026-12-09']);
    const [first] = days.get('2026-12-07')!;
    expect(first).toMatchObject({ kind: 'reminder', title: 'Study Biology', detail: 'Biology · Every day until Dec 9', icon: 'layers-outline', done: false });
    expect(days.get('2026-12-08')![0].done).toBe(true);
  });

  it('shows exams with a countdown', () => {
    const exam = reminder({ kind: 'exam', title: 'Chemistry', day: '2026-12-10', minute: null });
    const [item] = calendarAgenda(source({ reminders: [exam] }), '2026-12-01', '2026-12-31', NOW).get('2026-12-10')!;
    expect(item).toMatchObject({ kind: 'exam', detail: 'Exam · in 3 days', icon: 'school-outline', tone: 'alert' });
  });

  it('shows study sessions from their start to their end, as their own kind', () => {
    const maths = reminder({
      kind: 'study',
      title: 'Maths',
      minute: 9 * 60 + 30,
      endMinute: 11 * 60,
      repeat: 'weekly',
      repeatDays: [1, 2, 3, 4, 5],
      link: { kind: 'deck', id: 'd1', title: 'Algebra' },
    });
    const days = calendarAgenda(source({ reminders: [maths] }), '2026-12-07', '2026-12-13', NOW);
    expect([...days.keys()]).toEqual(['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']);
    expect(days.get('2026-12-07')![0]).toMatchObject({
      kind: 'study',
      title: 'Maths',
      minute: 9 * 60 + 30,
      until: 11 * 60,
      detail: 'Study session · 1 h 30 min · Algebra · Every weekday',
      icon: 'layers-outline',
      tone: 'calm',
    });
    expect(shownKinds(['study']).has('study')).toBe(true);
    expect(shownKinds(['reminders']).has('study')).toBe(false);
  });

  it('adds path sessions with their topic and path, dropping past skipped ones', () => {
    const sessions = [
      session(),
      session({ id: 's2', day: '2026-12-06', status: 'skipped' }),
      session({ id: 's3', day: '2026-12-05', status: 'missed', nodeId: null }),
    ];
    const days = calendarAgenda(source({ sessions }), '2026-12-01', '2026-12-31', NOW);
    expect(days.get('2026-12-07')![0]).toMatchObject({
      kind: 'session',
      title: 'Learn: Lists',
      detail: 'Python for data · 45 min',
      minute: 19 * 60,
      until: 19 * 60 + 45,
      href: '/paths/p1/topic/n1?sessionId=s1',
    });
    expect(days.has('2026-12-06')).toBe(false);
    expect(days.get('2026-12-05')![0]).toMatchObject({ faded: true, detail: 'Python for data · 45 min · Missed', href: '/paths/p1/schedule' });
  });

  it('groups Recall me cards by minute, and brings those still waiting to today', () => {
    const recalls = [
      { id: 'c1', deckId: 'd1', deckName: 'Physics', front: 'Ohm’s law?', recallAt: at(7, 15) },
      { id: 'c2', deckId: 'd2', deckName: 'Maths', front: 'Pi?', recallAt: at(7, 15) },
      { id: 'c3', deckId: 'd1', deckName: 'Physics', front: 'Units of charge?', recallAt: at(3, 9) },
      { id: 'c4', deckId: 'd1', deckName: 'Physics', front: 'What is a volt?', recallAt: at(9, 8) },
    ];
    const days = calendarAgenda(source({ recalls }), '2026-12-01', '2026-12-31', NOW);
    const today = days.get('2026-12-07')!;
    expect(today.map((i) => i.title)).toEqual(['Units of charge?', 'Recall 2 cards']);
    expect(today[0]).toMatchObject({ minute: null, detail: 'Physics · Ready now', href: '/study/d1?cards=c3' });
    expect(today[1]).toMatchObject({ minute: 15 * 60, detail: 'Physics, Maths · Recall me', href: '/recall' });
    expect(days.has('2026-12-03')).toBe(false);
    expect(days.get('2026-12-09')![0].title).toBe('What is a volt?');
  });

  it('counts flashcards and Memories due today, and those coming due later', () => {
    const days = calendarAgenda(
      source({ cardDue: ['2026-12-01', '2026-12-07', '2026-12-09', '2026-12-09', '2027-01-04'], memoryDue: ['2026-12-10'], memoryFresh: 3 }),
      '2026-12-01',
      '2026-12-31',
      NOW,
    );
    expect(days.get('2026-12-07')!.map((i) => [i.title, i.href])).toEqual([
      ['2 flashcards due', '/revise?due=1'],
      ['3 Memories questions to answer', '/memories'],
    ]);
    expect(days.get('2026-12-09')![0]).toMatchObject({ title: '2 flashcards come due', href: null });
    expect(days.get('2026-12-10')![0].title).toBe('1 Memories question comes back');
    expect(days.has('2026-12-01')).toBe(false);
  });

  it('notes what was studied on past days, last in the day', () => {
    const studied = new Map([
      ['2026-12-07', { cards: 12, seconds: 25 * 60 }],
      ['2026-12-05', { cards: 0, seconds: 20 }],
      ['2026-12-04', { cards: 5, seconds: 0 }],
    ]);
    const days = calendarAgenda(source({ studied, reminders: [reminder({ minute: null })] }), '2026-12-01', '2026-12-31', NOW);
    expect(days.get('2026-12-07')!.map((i) => i.title)).toEqual(['Study Biology', 'Studied 25 min']);
    expect(days.get('2026-12-07')![1].detail).toBe('12 cards reviewed');
    expect(days.has('2026-12-05')).toBe(false);
    expect(days.get('2026-12-04')![0].title).toBe('Reviewed 5 cards');
  });

  it('lists all-day items first, then by time', () => {
    const items = calendarAgenda(
      source({ reminders: [reminder({ id: 'late', minute: 20 * 60, title: 'Late' }), reminder({ id: 'all', minute: null, title: 'All day' })], sessions: [session()] }),
      '2026-12-07',
      '2026-12-07',
      NOW,
    ).get('2026-12-07')!;
    expect(items.map((i) => i.title)).toEqual(['All day', 'Learn: Lists', 'Late']);
  });
});

describe('the month', () => {
  it('lays a month out in weeks from Sunday', () => {
    const cells = monthCells(new Date(2026, 11, 15));
    // 1 December 2026 is a Tuesday.
    expect(cells.slice(0, 3)).toEqual([null, null, '2026-12-01']);
    expect(cells.length % 7).toBe(0);
    expect(cells.filter(Boolean)).toHaveLength(31);
    expect(monthRange('2026-02-14')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });

  it('marks a day with each kind’s colour once, most important first', () => {
    const days = calendarAgenda(
      source({ reminders: [reminder({ kind: 'exam' }), reminder({ id: 'r2' })], sessions: [session()], cardDue: ['2026-12-07'], studied: new Map([['2026-12-07', { cards: 1, seconds: 600 }]]) }),
      '2026-12-07',
      '2026-12-07',
      NOW,
    );
    expect(dayMarks(days.get('2026-12-07')!)).toEqual(['alert', 'primary', 'warning', 'calm']);
  });

  it('shows only the kinds chosen', () => {
    expect([...shownKinds(['reminders', 'reviews'])].sort()).toEqual(['due', 'exam', 'memories', 'reminder']);
  });
});

describe('examsAhead', () => {
  it('lists exams in the next month that aren’t ticked off, soonest first', () => {
    const exams = [
      reminder({ id: 'far', kind: 'exam', day: '2027-02-01' }),
      reminder({ id: 'b', kind: 'exam', day: '2026-12-20' }),
      reminder({ id: 'a', kind: 'exam', day: '2026-12-09' }),
      reminder({ id: 'done', kind: 'exam', day: '2026-12-10', doneDays: ['2026-12-10'] }),
      reminder({ id: 'past', kind: 'exam', day: '2026-12-01' }),
      reminder({ id: 'plain', day: '2026-12-08' }),
    ];
    expect(examsAhead(exams, NOW).map((x) => x.reminder.id)).toEqual(['a', 'b']);
  });
});

describe('tidyFilters', () => {
  it('shows all but the hidden filters, in order, and everything when nothing sensible is saved', () => {
    expect(tidyFilters({ hidden: ['studied', 'nope', 'paths'] })).toEqual(['study', 'reminders', 'recall', 'reviews']);
    expect(tidyFilters({ hidden: [] })).toEqual(ALL_FILTERS);
    expect(tidyFilters('paths')).toEqual(['study', 'reminders', 'paths', 'recall', 'reviews', 'studied']);
    expect(tidyFilters({ hidden: 'paths' })).toEqual(ALL_FILTERS);
  });

  it('reads the shown filters an older app saved as a list, with study sessions shown', () => {
    expect(tidyFilters(['studied', 'nope', 'paths'])).toEqual(['study', 'paths', 'studied']);
    expect(tidyFilters([])).toEqual(['study']);
  });

  it('saves the hidden filters, so one added later shows', () => {
    expect(savedFilters(['reminders', 'paths'])).toEqual({ hidden: ['study', 'recall', 'reviews', 'studied'] });
    expect(tidyFilters(savedFilters(['reminders', 'paths']))).toEqual(['reminders', 'paths']);
  });
});
