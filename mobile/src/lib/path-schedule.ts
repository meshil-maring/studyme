// The study calendar for a learning path, worked out by fixed rules (no AI): each topic's time is
// split into learning, practice and a quiz, with spaced revision after it, and placed day by day
// in the student's study days and time window, in roadmap order, with breaks and without
// overlapping anything already on the calendar.
import { addDays, dayKey, fromDayKey } from './dates';
import { windowsTotal, type Availability, type PathNode, type SessionKind, type TimeWindow } from './paths';

/** Days after a topic's quiz when it is revised. */
export const REVISION_DAYS = [1, 3, 7] as const;
/** Shortest session worth having, in minutes. Times are on a 5-minute grid. */
export const MIN_SESSION = 10;
/** Most days the scheduler looks ahead, so a tiny availability can't loop for ever. */
export const MAX_DAYS = 3 * 365;

export type Block = { nodeId: string | null; kind: SessionKind; minutes: number; replacesId?: string | null };
export type Placed = { nodeId: string | null; kind: SessionKind; day: string; startMinute: number; minutes: number; replacesId: string | null };
/** Something already on the calendar that new sessions must keep clear of. */
export type Busy = { day: string; startMinute: number; minutes: number };

const round5 = (n: number) => Math.max(5, Math.round(n / 5) * 5);
const ceil5 = (n: number) => Math.ceil(n / 5) * 5;

/** Splits `minutes` (on the 5-minute grid) into sessions no longer than `max`, as equal as can be. */
export function chunk(minutes: number, max: number): number[] {
  if (minutes <= 0) return [];
  const total = Math.max(MIN_SESSION, round5(minutes));
  const n = Math.max(1, Math.ceil(total / max));
  const base = Math.floor(total / n / 5) * 5;
  let extra = total - base * n;
  return Array.from({ length: n }, () => {
    const add = extra > 0 ? 5 : 0;
    extra -= add;
    return Math.max(MIN_SESSION, base + add);
  });
}

export type TopicParts = { main: Block[]; revisions: { block: Block; afterDays: number }[] };

/**
 * How a topic's estimated time is spent. Topics: learning, then practice (the student's practice
 * share of what's left), then a quiz, plus short revisions after it. Projects: project sessions only.
 */
export function topicParts(node: Pick<PathNode, 'id' | 'kind' | 'estMinutes'>, availability: Availability, practiceShare: number): TopicParts {
  // A session fits in one study time, so none is longer than the longest of them.
  const longest = Math.max(0, ...availability.windows.map((w) => w.to - w.from));
  const max = Math.max(MIN_SESSION, Math.min(availability.maxSessionMinutes, availability.minutesPerDay, longest));
  const total = Math.max(MIN_SESSION, node.estMinutes || 60);
  const block = (kind: SessionKind, minutes: number): Block => ({ nodeId: node.id, kind, minutes });
  if (node.kind === 'project') return { main: chunk(total, max).map((m) => block('project', m)), revisions: [] };

  const quiz = Math.min(30, Math.max(MIN_SESSION, round5(total * 0.1)));
  const revision = Math.min(max, Math.max(MIN_SESSION, round5(total * 0.05)));
  const rest = Math.max(MIN_SESSION, total - quiz - revision * REVISION_DAYS.length);
  const practice = rest >= 2 * MIN_SESSION ? Math.max(MIN_SESSION, round5(rest * practiceShare)) : 0;
  const learn = Math.max(MIN_SESSION, rest - practice);
  return {
    main: [
      ...chunk(learn, max).map((m) => block('learn', m)),
      ...chunk(practice, max).map((m) => block('practice', m)),
      block('quiz', Math.min(max, quiz)),
    ],
    revisions: REVISION_DAYS.map((afterDays) => ({ block: block('revision', revision), afterDays })),
  };
}

/** Whether two sessions on the same day overlap, counting `gap` minutes needed between them. */
export function overlaps(a: Busy, b: Busy, gap = 0): boolean {
  return a.day === b.day && a.startMinute < b.startMinute + b.minutes + gap && b.startMinute < a.startMinute + a.minutes + gap;
}

/** Every pair of sessions that overlap (for checking a calendar). */
export function findOverlaps<T extends Busy>(sessions: T[]): [T, T][] {
  const pairs: [T, T][] = [];
  const byDay = new Map<string, T[]>();
  for (const s of sessions) byDay.set(s.day, [...(byDay.get(s.day) ?? []), s]);
  for (const list of byDay.values()) {
    const sorted = [...list].sort((a, b) => a.startMinute - b.startMinute);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length && sorted[j].startMinute < sorted[i].startMinute + sorted[i].minutes; j++) {
        pairs.push([sorted[i], sorted[j]]);
      }
    }
  }
  return pairs;
}

/** The earliest start at or after `from` where `minutes` fit before `to` without touching `busy`. */
export function firstFit(busy: Busy[], day: string, from: number, to: number, minutes: number, gap: number): number | null {
  let start = ceil5(from);
  const today = busy.filter((b) => b.day === day).sort((a, b) => a.startMinute - b.startMinute);
  for (let moved = true; moved; ) {
    moved = false;
    for (const b of today) {
      if (overlaps({ day, startMinute: start, minutes }, b, gap)) {
        start = ceil5(b.startMinute + b.minutes + gap);
        moved = true;
      }
    }
  }
  return start + minutes <= to ? start : null;
}

export type ScheduleInput = {
  availability: Availability;
  /** First day to plan, YYYY-MM-DD. */
  startDay: string;
  /** On the first day, nothing starts before this (minutes after midnight), e.g. now. */
  notBefore?: number;
  /** Work in roadmap order: each block goes after the one before. */
  main: Block[];
  /** Revisions with a fixed day (e.g. for topics quizzed before), placed on that day or the next study day. */
  revisions?: { block: Block; dueDay: string }[];
  /** Revisions to add after each topic's last main block (its quiz), by node id. */
  revisionsAfter?: Map<string, { block: Block; afterDays: number }[]>;
  busy?: Busy[];
  /** Minutes of this path already planned on a day, counted against its daily time. */
  load?: Map<string, number>;
  /** Target finish day; the plan says if it runs past it. */
  endDay?: string | null;
};

export type ScheduleResult = {
  sessions: Placed[];
  /** Last day with a session; null when nothing was planned. */
  lastDay: string | null;
  /** The plan runs past the target finish day. */
  late: boolean;
  /** Blocks that found no room within MAX_DAYS. */
  unplaced: number;
};

/**
 * Places the blocks on the calendar. Each study day: revision that is due goes first (forgetting
 * doesn't wait), then roadmap work in order until the day's time is used. A block that doesn't
 * fit in what's left of a day waits for the next, so the order never changes.
 */
export function schedule(input: ScheduleInput): ScheduleResult {
  const a = input.availability;
  const daily = Math.min(a.minutesPerDay, windowsTotal(a.windows));
  const windows = [...a.windows].sort((x, y) => x.from - y.from);
  const busy = [...(input.busy ?? [])];
  const queue = [...input.main];
  const due = [...(input.revisions ?? [])].sort((x, y) => x.dueDay.localeCompare(y.dueDay));
  const sessions: Placed[] = [];
  // The last main block of each node, so its revisions can be added when it is placed.
  const lastOf = new Map<string, number>();
  queue.forEach((b, i) => b.nodeId && lastOf.set(b.nodeId, i));
  let index = 0;

  const start = fromDayKey(input.startDay);
  for (let d = 0; d < MAX_DAYS && (index < queue.length || due.length > 0); d++) {
    const date = addDays(start, d);
    const day = dayKey(date);
    if (!a.days.includes(date.getDay())) continue;
    let used = input.load?.get(day) ?? 0;
    // Nothing starts before this: now (on the first day), then the end of the last session plus a break.
    let cursor = d === 0 && input.notBefore !== undefined ? input.notBefore : 0;

    /** The earliest start for a block in one of the day's study times, from the cursor on. */
    const findStart = (minutes: number): number | null => {
      for (const w of windows) {
        if (w.to <= cursor) continue;
        const at = firstFit(busy, day, Math.max(w.from, cursor), w.to, minutes, a.breakMinutes);
        if (at !== null) return at;
      }
      return null;
    };

    const place = (block: Block): boolean => {
      if (used + block.minutes > daily) return false;
      const at = findStart(block.minutes);
      if (at === null) return false;
      const placed: Placed = { nodeId: block.nodeId, kind: block.kind, day, startMinute: at, minutes: block.minutes, replacesId: block.replacesId ?? null };
      sessions.push(placed);
      busy.push(placed);
      used += block.minutes;
      cursor = at + block.minutes + a.breakMinutes;
      return true;
    };

    // Revision due today or earlier, oldest first; what doesn't fit waits for the next study day.
    for (let i = 0; i < due.length && due[i].dueDay <= day; ) {
      if (place(due[i].block)) due.splice(i, 1);
      else i++;
    }
    while (index < queue.length && place(queue[index])) {
      const block = queue[index];
      if (block.nodeId && lastOf.get(block.nodeId) === index) {
        for (const r of input.revisionsAfter?.get(block.nodeId) ?? []) {
          due.push({ block: r.block, dueDay: dayKey(addDays(date, r.afterDays)) });
        }
        due.sort((x, y) => x.dueDay.localeCompare(y.dueDay));
      }
      index++;
    }
  }

  const lastDay = sessions.reduce<string | null>((last, s) => (last === null || s.day > last ? s.day : last), null);
  return {
    sessions,
    lastDay,
    late: Boolean(input.endDay && lastDay && lastDay > input.endDay),
    unplaced: queue.length - index + due.length,
  };
}

// --- a path's calendar ------------------------------------------------------------------------

/** A session as the planner needs to know it (data/paths.ts PathSession has these). */
export type KnownSession = Busy & {
  id: string;
  nodeId: string | null;
  kind: SessionKind;
  status: 'planned' | 'done' | 'missed' | 'skipped';
  edited: boolean;
};

export type PlanWork = {
  main: Block[];
  revisions: { block: Block; dueDay: string }[];
  revisionsAfter: Map<string, { block: Block; afterDays: number }[]>;
};

/**
 * The work still to schedule for a path: for each topic and project not skipped, in roadmap order
 * (completed ones only for their revisions), its parts less those already done, skipped on purpose, or kept on the calendar
 * (sessions the student placed by hand). Missed sessions are made up: the first new block of the same topic
 * and kind says which missed session it replaces.
 */
export function remainingWork(
  items: (Pick<PathNode, 'id' | 'kind' | 'estMinutes' | 'state'> & { completedAt?: string | null })[],
  sessions: KnownSession[],
  availability: Availability,
  practiceShare: number,
): PlanWork {
  const work: PlanWork = { main: [], revisions: [], revisionsAfter: new Map() };
  for (const item of items) {
    if (item.state === 'skipped') continue;
    const full = topicParts(item, availability, practiceShare);
    // A completed topic has no work left, but its revisions still come: finishing doesn't mean remembered.
    const parts = item.state === 'completed' ? { ...full, main: [] } : full;
    const mine = sessions.filter((s) => s.nodeId === item.id);
    // Done, skipped on purpose, or placed by hand: not scheduled again.
    const covered = (kind: SessionKind) =>
      mine.filter((s) => s.kind === kind && (s.status === 'done' || s.status === 'skipped' || (s.status === 'planned' && s.edited))).length;
    const missed = (kind: SessionKind) => mine.filter((s) => s.kind === kind && s.status === 'missed').map((s) => s.id);

    const coveredLeft = new Map<SessionKind, number>();
    const missedLeft = new Map<SessionKind, string[]>();
    const main: Block[] = [];
    for (const block of parts.main) {
      if (!coveredLeft.has(block.kind)) coveredLeft.set(block.kind, covered(block.kind));
      if (!missedLeft.has(block.kind)) missedLeft.set(block.kind, missed(block.kind));
      const left = coveredLeft.get(block.kind)!;
      if (left > 0) {
        coveredLeft.set(block.kind, left - 1);
        continue;
      }
      main.push({ ...block, replacesId: missedLeft.get(block.kind)!.shift() ?? null });
    }
    work.main.push(...main);

    // Revisions: still needed only for those not done yet.
    const revisionsDone = covered('revision');
    const revisionsMissed = missed('revision');
    const wanted = parts.revisions.slice(revisionsDone).map((r) => ({ ...r, block: { ...r.block, replacesId: revisionsMissed.shift() ?? null } }));
    if (wanted.length === 0) continue;
    if (main.length > 0) {
      work.revisionsAfter.set(item.id, wanted);
      continue;
    }
    // The topic's own work is done or already on the calendar: its revisions count from its quiz
    // (or, with no quiz, its last session).
    const anchor =
      latest(mine.filter((s) => s.kind === 'quiz' && s.status !== 'missed' && s.status !== 'skipped')) ??
      latest(mine.filter((s) => s.kind !== 'revision' && s.status !== 'missed' && s.status !== 'skipped'));
    // With no sessions at all (finished early), they count from the day it was completed.
    const from = anchor ? fromDayKey(anchor.day) : item.completedAt ? new Date(item.completedAt) : null;
    for (const r of wanted) {
      work.revisions.push({ block: r.block, dueDay: from ? dayKey(addDays(from, r.afterDays)) : '0000-00-00' });
    }
  }
  return work;
}

const latest = <T extends Busy>(list: T[]): T | undefined =>
  [...list].sort((x, y) => y.day.localeCompare(x.day) || y.startMinute - x.startMinute)[0];

/**
 * Planned sessions whose time has passed, as of `today` at `nowMinute`: they were missed.
 */
export function pastPlanned<T extends KnownSession>(sessions: T[], today: string, nowMinute: number): T[] {
  return sessions.filter((s) => s.status === 'planned' && (s.day < today || (s.day === today && s.startMinute + s.minutes <= nowMinute)));
}

/** Study days missed in a row after which a path pauses itself, so missed work doesn't pile up. */
export const AUTO_PAUSE_DAYS = 3;

/**
 * Study days in a row, counting back from yesterday, on which sessions were missed and none was
 * done. Days with nothing planned (or only skipped sessions) don't break the run; a day with a
 * session done does, and so does a session done today. Only days from `since` on count.
 */
export function missedDaysInARow(sessions: { day: string; status: string }[], today: string, since = '0000-00-00'): number {
  if (sessions.some((s) => s.day === today && s.status === 'done')) return 0;
  const days = new Map<string, { done: boolean; missed: boolean }>();
  for (const s of sessions) {
    if (s.day >= today || s.day < since) continue;
    const d = days.get(s.day) ?? { done: false, missed: false };
    if (s.status === 'done') d.done = true;
    if (s.status === 'missed') d.missed = true;
    days.set(s.day, d);
  }
  let run = 0;
  for (const day of [...days.keys()].sort().reverse()) {
    const d = days.get(day)!;
    if (d.done) break;
    if (d.missed) run += 1;
  }
  return run;
}

// --- study times shared with another path -----------------------------------------------------

/** Another path studied on some of the same days, in some of the same times. */
export type TimeClash = { pathId: string; title: string; days: number[]; windows: TimeWindow[] };

/**
 * Where these study days and times run into each other path's: the days both use, and the part
 * of each time both use. Paths that share no day, or no minute of a day, aren't listed.
 */
export function timeClashes(
  availability: Pick<Availability, 'days' | 'windows'>,
  others: { id: string; title: string; availability: Pick<Availability, 'days' | 'windows'> }[],
): TimeClash[] {
  const clashes: TimeClash[] = [];
  for (const other of others) {
    const days = availability.days.filter((d) => other.availability.days.includes(d));
    if (days.length === 0) continue;
    const windows: TimeWindow[] = [];
    for (const w of availability.windows) {
      for (const o of other.availability.windows) {
        const from = Math.max(w.from, o.from);
        const to = Math.min(w.to, o.to);
        if (from < to) windows.push({ from, to });
      }
    }
    if (windows.length > 0) clashes.push({ pathId: other.id, title: other.title, days, windows: windows.sort((x, y) => x.from - y.from) });
  }
  return clashes;
}
