import { addDays, dayKey, fromDayKey } from '@/lib/dates';
import {
  chunk,
  findOverlaps,
  firstFit,
  pastPlanned,
  remainingWork,
  schedule,
  timeClashes,
  topicParts,
  type Block,
  type KnownSession,
  type Placed,
} from '@/lib/path-schedule';
import { DEFAULT_AVAILABILITY, type Availability } from '@/lib/paths';

// 2026-12-07 is a Monday.
const MONDAY = '2026-12-07';
const weekday = (day: string) => fromDayKey(day).getDay();
const plus = (day: string, n: number) => dayKey(addDays(fromDayKey(day), n));

const AVAIL: Availability = { days: [1, 3, 5], windows: [{ from: 18 * 60, to: 21 * 60 }], minutesPerDay: 90, breakMinutes: 10, maxSessionMinutes: 45 };

const topic = (id: string, estMinutes = 120) => ({ id, kind: 'topic' as const, estMinutes, state: 'not_started' as const });

/** Everything the calendar must never do, checked on any result. */
function expectValid(sessions: Placed[], a: Availability) {
  expect(findOverlaps(sessions)).toEqual([]);
  const byDay = new Map<string, Placed[]>();
  for (const s of sessions) {
    expect(a.days).toContain(weekday(s.day));
    // Inside one of the study times, never across two.
    expect(a.windows.some((w) => s.startMinute >= w.from && s.startMinute + s.minutes <= w.to)).toBe(true);
    expect(s.minutes).toBeLessThanOrEqual(a.maxSessionMinutes);
    expect(s.startMinute % 5).toBe(0);
    byDay.set(s.day, [...(byDay.get(s.day) ?? []), s]);
  }
  for (const list of byDay.values()) {
    expect(list.reduce((sum, s) => sum + s.minutes, 0)).toBeLessThanOrEqual(a.minutesPerDay);
    const sorted = [...list].sort((x, y) => x.startMinute - y.startMinute);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].startMinute).toBeGreaterThanOrEqual(sorted[i - 1].startMinute + sorted[i - 1].minutes + a.breakMinutes);
    }
  }
}

const inTimeOrder = (sessions: Placed[]) => [...sessions].sort((x, y) => x.day.localeCompare(y.day) || x.startMinute - y.startMinute);

describe('splitting time', () => {
  it('splits long work into sessions no longer than the maximum', () => {
    expect(chunk(100, 45)).toEqual([35, 35, 30]);
    expect(chunk(95, 45)).toEqual([35, 30, 30]);
    expect(chunk(90, 45)).toEqual([45, 45]);
    expect(chunk(40, 45)).toEqual([40]);
    expect(chunk(0, 45)).toEqual([]);
  });

  it('gives a topic learning, practice (by the practice share) and a quiz, then three revisions', () => {
    const parts = topicParts(topic('a', 120), AVAIL, 0.5);
    // 120 minutes: a 10-minute quiz, 3 × 10 revision, and the other 80 split evenly.
    expect(parts.main.map((b) => [b.kind, b.minutes])).toEqual([['learn', 40], ['practice', 40], ['quiz', 10]]);
    // Long work is split into sessions no longer than the maximum.
    expect(topicParts(topic('b', 300), AVAIL, 0.6).main.map((b) => b.kind)).toEqual(['learn', 'learn', 'practice', 'practice', 'practice', 'quiz']);
    expect(parts.revisions.map((r) => r.afterDays)).toEqual([1, 3, 7]);
    const total = [...parts.main, ...parts.revisions.map((r) => r.block)].reduce((s, b) => s + b.minutes, 0);
    expect(total).toBeGreaterThanOrEqual(115);
    expect(total).toBeLessThanOrEqual(130);
    const practice = parts.main.filter((b) => b.kind === 'practice').reduce((s, b) => s + b.minutes, 0);
    const learn = parts.main.filter((b) => b.kind === 'learn').reduce((s, b) => s + b.minutes, 0);
    expect(practice).toBeGreaterThanOrEqual(learn);
    expect(topicParts(topic('c', 300), AVAIL, 0.8).main.filter((b) => b.kind === 'practice').length).toBeGreaterThan(
      topicParts(topic('c', 300), AVAIL, 0.2).main.filter((b) => b.kind === 'practice').length,
    );
  });

  it('gives a project only project sessions', () => {
    const parts = topicParts({ id: 'p', kind: 'project', estMinutes: 100 }, AVAIL, 0.5);
    expect(parts.main.map((b) => b.kind)).toEqual(['project', 'project', 'project']);
    expect(parts.revisions).toEqual([]);
  });
});

describe('finding room', () => {
  it('starts after anything busy, leaving a break', () => {
    const busy = [{ day: MONDAY, startMinute: 1080, minutes: 30 }];
    expect(firstFit(busy, MONDAY, 1080, 1260, 30, 10)).toBe(1120);
    expect(firstFit(busy, plus(MONDAY, 1), 1080, 1260, 30, 10)).toBe(1080);
    expect(firstFit(busy, MONDAY, 1080, 1140, 30, 10)).toBeNull();
  });
});

describe('schedule', () => {
  const work = (ids: string[], est = 120) => {
    const main: Block[] = [];
    const revisionsAfter = new Map<string, { block: Block; afterDays: number }[]>();
    for (const id of ids) {
      const parts = topicParts(topic(id, est), AVAIL, 0.5);
      main.push(...parts.main);
      revisionsAfter.set(id, parts.revisions);
    }
    return { main, revisionsAfter };
  };

  it('keeps to study days, the time window, the daily limit and breaks, with no overlaps', () => {
    const result = schedule({ availability: AVAIL, startDay: MONDAY, ...work(['a', 'b', 'c', 'd']) });
    expect(result.unplaced).toBe(0);
    expectValid(result.sessions, AVAIL);
  });

  it('keeps roadmap order: every block of a topic before the next topic, the quiz last', () => {
    const { main, revisionsAfter } = work(['a', 'b', 'c']);
    const result = schedule({ availability: AVAIL, startDay: MONDAY, main, revisionsAfter });
    const order = inTimeOrder(result.sessions).filter((s) => s.kind !== 'revision');
    expect(order.map((s) => `${s.nodeId}:${s.kind}`)).toEqual(main.map((b) => `${b.nodeId}:${b.kind}`));
  });

  it("revises a topic on the 1st, 3rd and 7th day after its quiz, or the next study day", () => {
    const result = schedule({ availability: AVAIL, startDay: MONDAY, ...work(['a']) });
    const quiz = result.sessions.find((s) => s.kind === 'quiz')!;
    const revisions = result.sessions.filter((s) => s.kind === 'revision').map((s) => s.day);
    expect(revisions).toHaveLength(3);
    const firstStudyDayFrom = (day: string) => {
      for (let d = day; ; d = plus(d, 1)) if (AVAIL.days.includes(weekday(d))) return d;
    };
    expect(revisions).toEqual([1, 3, 7].map((n) => firstStudyDayFrom(plus(quiz.day, n))));
  });

  it('puts due revision first on its day', () => {
    const revision: Block = { nodeId: 'old', kind: 'revision', minutes: 15 };
    const result = schedule({ availability: AVAIL, startDay: MONDAY, ...work(['a']), revisions: [{ block: revision, dueDay: '2026-12-01' }] });
    expect(inTimeOrder(result.sessions)[0]).toMatchObject({ nodeId: 'old', kind: 'revision', day: MONDAY, startMinute: AVAIL.windows[0].from });
  });

  it('keeps clear of other sessions and of time already past today', () => {
    const busy = [{ day: MONDAY, startMinute: 1080, minutes: 60 }];
    const result = schedule({ availability: AVAIL, startDay: MONDAY, notBefore: 1150, busy, ...work(['a']) });
    expectValid([...result.sessions], AVAIL);
    expect(findOverlaps([...result.sessions, ...busy.map((b) => ({ ...b, nodeId: null, kind: 'learn' as const, replacesId: null }))])).toEqual([]);
    expect(result.sessions.filter((s) => s.day === MONDAY).every((s) => s.startMinute >= 1150)).toBe(true);
  });

  it('says when the plan runs past the target day', () => {
    const { main, revisionsAfter } = work(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(schedule({ availability: AVAIL, startDay: MONDAY, main, revisionsAfter, endDay: plus(MONDAY, 4) }).late).toBe(true);
    expect(schedule({ availability: AVAIL, startDay: MONDAY, main, revisionsAfter, endDay: '2027-12-31' }).late).toBe(false);
  });

  it('uses every study time of a day, e.g. 11:00–12:00 and 19:00–20:00, never across the gap', () => {
    const twoTimes: Availability = { ...AVAIL, days: [1], windows: [{ from: 11 * 60, to: 12 * 60 }, { from: 19 * 60, to: 20 * 60 }], minutesPerDay: 120 };
    const { main, revisionsAfter } = work(['a', 'b']);
    const result = schedule({ availability: twoTimes, startDay: MONDAY, main, revisionsAfter });
    expectValid(result.sessions, twoTimes);
    const monday = inTimeOrder(result.sessions).filter((s) => s.day === MONDAY);
    expect(monday.some((s) => s.startMinute < 12 * 60)).toBe(true);
    expect(monday.some((s) => s.startMinute >= 19 * 60)).toBe(true);
    // Roadmap order holds across the two times.
    const order = inTimeOrder(result.sessions).filter((s) => s.kind !== 'revision');
    expect(order.map((s) => `${s.nodeId}:${s.kind}`)).toEqual(main.map((b) => `${b.nodeId}:${b.kind}`));
  });

  it('starts in a later study time when the earlier one has passed today', () => {
    const twoTimes: Availability = { ...AVAIL, days: [1], windows: [{ from: 11 * 60, to: 12 * 60 }, { from: 19 * 60, to: 20 * 60 }], minutesPerDay: 120 };
    const result = schedule({ availability: twoTimes, startDay: MONDAY, notBefore: 14 * 60, ...work(['a']) });
    const today = result.sessions.filter((s) => s.day === MONDAY);
    expect(today.length).toBeGreaterThan(0);
    expect(today.every((s) => s.startMinute >= 19 * 60)).toBe(true);
  });

  it('keeps a session within the shortest gap it fits: none longer than the longest study time', () => {
    const short: Availability = { ...AVAIL, windows: [{ from: 7 * 60, to: 7 * 60 + 30 }, { from: 20 * 60, to: 20 * 60 + 30 }], minutesPerDay: 60 };
    const parts = topicParts(topic('a', 120), short, 0.5);
    expect(Math.max(...parts.main.map((b) => b.minutes))).toBeLessThanOrEqual(30);
  });

  it('gives up cleanly when there is no study day at all', () => {
    const result = schedule({ availability: { ...AVAIL, days: [] }, startDay: MONDAY, ...work(['a']) });
    expect(result.sessions).toEqual([]);
    expect(result.unplaced).toBe(3);
    expect(result.lastDay).toBeNull();
  });

  it('handles a large path quickly and validly', () => {
    const ids = Array.from({ length: 80 }, (_, i) => `t${i}`);
    const started = Date.now();
    const result = schedule({ availability: DEFAULT_AVAILABILITY, startDay: MONDAY, ...work(ids, 90) });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result.unplaced).toBe(0);
    expectValid(result.sessions, DEFAULT_AVAILABILITY);
  });
});

describe('rescheduling', () => {
  let n = 0;
  const session = (nodeId: string, kind: KnownSession['kind'], status: KnownSession['status'], day = MONDAY, edited = false): KnownSession => ({
    id: `s${++n}`,
    nodeId,
    kind,
    status,
    edited,
    day,
    startMinute: 1080,
    minutes: 30,
  });

  it('leaves out completed and skipped topics, and work already done', () => {
    const items = [{ ...topic('a'), state: 'completed' as const }, { ...topic('b'), state: 'skipped' as const }, topic('c')];
    const done = session('c', 'learn', 'done');
    const work = remainingWork(items, [done], AVAIL, 0.5);
    expect(work.main.every((b) => b.nodeId === 'c')).toBe(true);
    expect(work.main.map((b) => b.kind)).toEqual(['practice', 'quiz']);
  });

  it('makes up a missed session, saying which one it replaces', () => {
    const missed = session('a', 'learn', 'missed');
    const work = remainingWork([topic('a')], [missed], AVAIL, 0.5);
    expect(work.main[0]).toMatchObject({ nodeId: 'a', kind: 'learn', replacesId: missed.id });
    expect(work.main.slice(1).every((b) => !b.replacesId)).toBe(true);
  });

  it('keeps what the student placed by hand and what they skipped on purpose', () => {
    const moved = session('a', 'learn', 'planned', plus(MONDAY, 2), true);
    const skipped = session('a', 'practice', 'skipped');
    const work = remainingWork([topic('a')], [moved, skipped], AVAIL, 0.5);
    expect(work.main.map((b) => b.kind)).toEqual(['quiz']);
  });

  it("schedules a finished topic's revisions counting from its quiz", () => {
    const quiz = session('a', 'quiz', 'done', MONDAY);
    const sessions = [session('a', 'learn', 'done'), session('a', 'practice', 'done'), quiz, session('a', 'revision', 'done', plus(MONDAY, 1))];
    const work = remainingWork([topic('a')], sessions, AVAIL, 0.5);
    expect(work.main).toEqual([]);
    expect(work.revisions.map((r) => r.dueDay)).toEqual([plus(MONDAY, 3), plus(MONDAY, 7)]);
  });

  it('finds planned sessions whose time has passed', () => {
    const earlier = session('a', 'learn', 'planned', plus(MONDAY, -1));
    const endedToday = { ...session('a', 'learn', 'planned'), startMinute: 1000, minutes: 30 };
    const later = session('a', 'learn', 'planned');
    const done = session('a', 'learn', 'done', plus(MONDAY, -1));
    expect(pastPlanned([earlier, endedToday, later, done], MONDAY, 1040).map((s) => s.id)).toEqual([earlier.id, endedToday.id]);
  });
});

describe('timeClashes', () => {
  const mine = { days: [1, 3, 5], windows: [{ from: 18 * 60, to: 20 * 60 }] };
  it('finds the days and the part of the time two paths share', () => {
    const others = [
      { id: 'a', title: 'Python', availability: { days: [3, 5, 6], windows: [{ from: 19 * 60, to: 21 * 60 }] } },
      { id: 'b', title: 'Maths', availability: { days: [2, 4], windows: [{ from: 18 * 60, to: 20 * 60 }] } },
      { id: 'c', title: 'Chem', availability: { days: [1], windows: [{ from: 20 * 60, to: 21 * 60 }] } },
    ];
    expect(timeClashes(mine, others)).toEqual([{ pathId: 'a', title: 'Python', days: [3, 5], windows: [{ from: 19 * 60, to: 20 * 60 }] }]);
  });
});
