// What the learning-path screens show, worked out from the path's rows: labels, times, and the
// numbers on the progress screen. Completion (work done) and mastery (results) are always apart.
import type { IconName } from '@/components/ui';

import { addDays, dayKey, fromDayKey, shortDate, WEEKDAY_NAMES, WEEKDAYS } from './dates';
import type { MasteryLevel, PathMastery } from './path-mastery';
import { buildTree, completion, studyItems, type ExerciseAttempt, type ExerciseKind, type NodeState, type NodeTree, type PathNode, type PathSession, type SessionKind } from './paths';

import { uses24Hour } from './time-format';

const two = (n: number) => String(n).padStart(2, '0');

/**
 * "18:30" for 1110 minutes after midnight, whatever the time format: for what an AI reads, and for
 * working with times. What the student sees is showTime. The end of the day (1440) is "24:00".
 */
export const clock = (minute: number) => (minute === 24 * 60 ? '24:00' : `${two(Math.floor(minute / 60) % 24)}:${two(minute % 60)}`);

/** "9:30 am", "12:00 pm", "6:30 pm" for minutes after midnight; the end of the day (1440) is "12:00 am". */
export function clock12(minute: number): string {
  const hour = Math.floor(minute / 60) % 24;
  return `${hour % 12 || 12}:${two(minute % 60)} ${hour < 12 ? 'am' : 'pm'}`;
}

/** A time as the student wants it, "5:30 pm" or "17:30" (Settings → Time format, lib/time-format.ts). */
export const showTime = (minute: number) => (uses24Hour() ? clock(minute) : clock12(minute));

/**
 * A time the student typed, as minutes after midnight; null if it isn't one. Takes "17:30", "1730",
 * "17.30", "17", "5:30 pm", "5pm", "7 am" and "24:00" (the end of the day).
 */
export function parseClock(text: string): number | null {
  const m = /^\s*(\d{1,2})(?:[:.\s]?(\d{2}))?\s*([ap])?\.?\s*m?\.?\s*$/i.exec(text);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] === undefined ? 0 : Number(m[2]);
  const half = m[3]?.toLowerCase();
  if (minute > 59) return null;
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half === 'p' ? 12 : 0);
  }
  const total = hour * 60 + minute;
  return total <= 24 * 60 ? total : null;
}

/** "18:30–19:10", or "6:30 pm–7:10 pm". */
export const timeRange = (s: Pick<PathSession, 'startMinute' | 'minutes'>) => `${showTime(s.startMinute)}–${showTime(s.startMinute + s.minutes)}`;

/** "Today", "Tomorrow", or "Wed 9 Dec". */
export function dayLabel(day: string, today: string): string {
  if (day === today) return 'Today';
  if (day === dayKey(addDays(fromDayKey(today), 1))) return 'Tomorrow';
  if (day === dayKey(addDays(fromDayKey(today), -1))) return 'Yesterday';
  const date = fromDayKey(day);
  return `${WEEKDAYS[date.getDay()]} ${shortDate(date)}`;
}

/** "1 h 20 min", "45 min". */
export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h > 0 ? (m > 0 ? `${h} h ${m} min` : `${h} h`) : `${m} min`;
}

export const SESSION_KINDS: Record<SessionKind, { label: string; icon: IconName }> = {
  learn: { label: 'Learn', icon: 'book-outline' },
  practice: { label: 'Practise', icon: 'barbell-outline' },
  quiz: { label: 'Quiz', icon: 'help-circle-outline' },
  revision: { label: 'Revise', icon: 'repeat-outline' },
  project: { label: 'Project', icon: 'construct-outline' },
};

export const NODE_STATES: Record<NodeState, { label: string; icon: IconName }> = {
  not_started: { label: 'Not started', icon: 'ellipse-outline' },
  in_progress: { label: 'In progress', icon: 'time-outline' },
  completed: { label: 'Completed', icon: 'checkmark-circle' },
  skipped: { label: 'Skipped', icon: 'play-skip-forward-outline' },
};

export const MASTERY_LEVELS: Record<MasteryLevel, { label: string; tone: 'muted' | 'primary' | 'alert' | 'calm' | 'warning' }> = {
  not_started: { label: 'No results yet', tone: 'muted' },
  learning: { label: 'Learning', tone: 'primary' },
  struggling: { label: 'Needs work', tone: 'alert' },
  passed: { label: 'Passed', tone: 'warning' },
  mastered: { label: 'Mastered', tone: 'calm' },
};

export const EXERCISE_LABELS: Record<ExerciseKind, string> = {
  mcq: 'Multiple choice',
  coding: 'Coding',
  problem: 'Problem',
  assignment: 'Assignment',
  mini_project: 'Mini-project',
  project: 'Project',
};

export const WEEKDAY_OPTIONS = [1, 2, 3, 4, 5, 6, 0].map((d) => ({ day: d, label: WEEKDAYS[d] }));

/** When two paths' study times meet, e.g. "Mon, Wed · 19:00–20:00"; Monday first, every day as "Every day". */
export function clashWhen(clash: { days: number[]; windows: { from: number; to: number }[] }): string {
  const days =
    clash.days.length === 7
      ? 'Every day'
      : WEEKDAY_OPTIONS.filter((o) => clash.days.includes(o.day))
          .map((o) => o.label)
          .join(', ');
  return `${days} · ${clash.windows.map((w) => `${showTime(w.from)}–${showTime(w.to)}`).join(', ')}`;
}

/** The stage the student is in: the first with a topic or project not completed or skipped. */
export function currentStage(tree: NodeTree[]): NodeTree | null {
  const open = (n: NodeTree): boolean =>
    ((n.kind === 'topic' || n.kind === 'project') && n.state !== 'completed' && n.state !== 'skipped') || n.children.some(open);
  return tree.find((s) => s.kind === 'stage' && open(s)) ?? null;
}

/** Topics and projects under a node, at any depth. */
export function itemsUnder(node: NodeTree): PathNode[] {
  return node.children.flatMap((c) => (c.kind === 'topic' || c.kind === 'project' ? [c, ...itemsUnder(c)] : itemsUnder(c)));
}

/** The next topic or project to study: the first in roadmap order not completed or skipped. */
export function nextItem(nodes: PathNode[]): PathNode | null {
  return studyItems(nodes).find((n) => n.state !== 'completed' && n.state !== 'skipped') ?? null;
}

export type PathStats = {
  completion: { done: number; skipped: number; total: number; percent: number };
  mastery: { mastered: number; passed: number; struggling: number; percent: number };
  currentStage: string | null;
  modules: { done: number; total: number };
  today: { minutesStudied: number; minutesPlanned: number; sessionsDone: number; sessionsPlanned: number };
  /** The last 7 days: days with a planned session, and how many of those had one done. */
  week: { daysPlanned: number; daysStudied: number; minutes: number; missed: number };
  exercises: { attempted: number; solved: number; attempts: number; passRate: number | null };
  quizzes: { topics: number; averageBest: number | null };
  upcoming: PathSession[];
  milestones: PathNode[];
};

/** The numbers on a path's progress screen, all measured. */
export function pathStats(input: {
  nodes: PathNode[];
  sessions: PathSession[];
  mastery: PathMastery;
  attempts: ExerciseAttempt[];
  today: string;
  /** Study on the path outside its sessions (data/study-time.ts), counted in today and this week. */
  outside?: { day: string; seconds: number }[];
}): PathStats {
  const { nodes, sessions, mastery, attempts, today } = input;
  const outside = input.outside ?? [];
  const tree = buildTree(nodes);
  const items = studyItems(nodes);
  const modules = nodes.filter((n) => n.kind === 'module');
  const treeById = new Map<string, NodeTree>();
  const index = (n: NodeTree) => {
    treeById.set(n.id, n);
    n.children.forEach(index);
  };
  tree.forEach(index);
  const moduleDone = (m: PathNode) => {
    const under = itemsUnder(treeById.get(m.id) ?? { ...m, children: [] });
    return under.length > 0 && under.every((n) => n.state === 'completed' || n.state === 'skipped');
  };

  const weekStart = dayKey(addDays(fromDayKey(today), -6));
  const week = sessions.filter((s) => s.day >= weekStart && s.day <= today);
  const plannedDays = new Set(week.map((s) => s.day));
  const weekOutside = outside.filter((o) => o.day >= weekStart && o.day <= today);
  const outsideSeconds = (list: { seconds: number }[]) => list.reduce((sum, o) => sum + o.seconds, 0);
  const studiedDays = new Set([...week.filter((s) => s.status === 'done').map((s) => s.day), ...weekOutside.filter((o) => o.seconds >= 60).map((o) => o.day)]);
  const todays = sessions.filter((s) => s.day === today && s.status !== 'skipped');

  const solved = new Set(attempts.filter((a) => a.passed && !a.solutionSeen).map((a) => a.exerciseId));
  const quizBests = [...mastery.topics.values()].map((t) => t.quiz.best).filter((b): b is number => b !== null);

  const stageOpen = currentStage(tree);
  const levels = [...mastery.topics.entries()].filter(([id]) => items.find((n) => n.id === id)?.state !== 'skipped').map(([, m]) => m.level);

  return {
    completion: completion(nodes),
    mastery: {
      mastered: levels.filter((l) => l === 'mastered').length,
      passed: levels.filter((l) => l === 'passed').length,
      struggling: levels.filter((l) => l === 'struggling').length,
      percent: mastery.masteredPercent,
    },
    currentStage: stageOpen?.title ?? null,
    modules: { done: modules.filter(moduleDone).length, total: modules.length },
    today: {
      minutesStudied: Math.round(
        (todays.filter((s) => s.status === 'done').reduce((sum, s) => sum + s.seconds, 0) + outsideSeconds(outside.filter((o) => o.day === today))) / 60,
      ),
      minutesPlanned: todays.filter((s) => s.status !== 'missed').reduce((sum, s) => sum + s.minutes, 0),
      sessionsDone: todays.filter((s) => s.status === 'done').length,
      sessionsPlanned: todays.filter((s) => s.status !== 'missed').length,
    },
    week: {
      daysPlanned: plannedDays.size,
      daysStudied: studiedDays.size,
      minutes: Math.round((week.filter((s) => s.status === 'done').reduce((sum, s) => sum + s.seconds, 0) + outsideSeconds(weekOutside)) / 60),
      missed: week.filter((s) => s.status === 'missed').length,
    },
    exercises: {
      attempted: new Set(attempts.map((a) => a.exerciseId)).size,
      solved: solved.size,
      attempts: attempts.length,
      passRate: attempts.length ? Math.round((attempts.filter((a) => a.passed).length / attempts.length) * 100) : null,
    },
    quizzes: { topics: quizBests.length, averageBest: quizBests.length ? Math.round(quizBests.reduce((a, b) => a + b, 0) / quizBests.length) : null },
    upcoming: sessions.filter((s) => s.status === 'planned' && s.day >= today).slice(0, 5),
    milestones: tree.flatMap((stage) => (stage.kind === 'stage' && itemsUnder(stage).some((n) => n.state !== 'completed' && n.state !== 'skipped') ? stage.children.filter((c) => c.kind === 'milestone') : [])).slice(0, 3),
  };
}

/** Days to offer when moving a session: today and the next two weeks. */
export function dayOptions(today: string, count = 15): { day: string; label: string }[] {
  return Array.from({ length: count }, (_, i) => {
    const day = dayKey(addDays(fromDayKey(today), i));
    return { day, label: dayLabel(day, today) };
  });
}

/** How far back the Today tab looks for missed sessions. */
export const MISSED_RECAP_DAYS = 7;

export type MissedItem = { missed: PathSession; movedTo: PathSession | null };

export type MissedRecap = {
  /** Missed sessions in the last week, newest first, each with where its work went (if planned again). */
  items: MissedItem[];
  /** The same, by day (newest first), then by path within the day (in the order first met). */
  days: { day: string; paths: { pathId: string; items: MissedItem[] }[] }[];
  /** All of them were yesterday. */
  yesterday: boolean;
};

/** A recent past day: "Yesterday", "Wednesday", or "Wednesday, Nov 25" once it's a week back. */
export function pastDayLabel(day: string, today: string): string {
  const back = Math.round((fromDayKey(today).getTime() - fromDayKey(day).getTime()) / 86_400_000);
  if (back === 1) return 'Yesterday';
  const date = fromDayKey(day);
  return back > 1 && back < 7 ? WEEKDAY_NAMES[date.getDay()] : `${WEEKDAY_NAMES[date.getDay()]}, ${shortDate(date)}`;
}

/**
 * Sessions missed lately, and where the calendar put that work again: the next planned session for
 * the same topic (the same kind of session if there is one). Null when nothing was missed.
 */
export function missedRecap(sessions: PathSession[], today: string): MissedRecap | null {
  const since = dayKey(addDays(fromDayKey(today), -MISSED_RECAP_DAYS));
  const yesterday = dayKey(addDays(fromDayKey(today), -1));
  const missed = sessions
    .filter((s) => s.status === 'missed' && s.day < today && s.day >= since)
    .sort((a, b) => b.day.localeCompare(a.day) || b.startMinute - a.startMinute);
  if (missed.length === 0) return null;
  const ahead = sessions
    .filter((s) => s.status === 'planned' && s.day >= today)
    .sort((a, b) => a.day.localeCompare(b.day) || a.startMinute - b.startMinute);
  const items = missed.map((m) => {
    const same = ahead.filter((s) => s.pathId === m.pathId && s.nodeId !== null && s.nodeId === m.nodeId);
    return { missed: m, movedTo: same.find((s) => s.kind === m.kind) ?? same[0] ?? null };
  });
  const days: MissedRecap['days'] = [];
  for (const item of items) {
    let day = days.find((d) => d.day === item.missed.day);
    if (!day) days.push((day = { day: item.missed.day, paths: [] }));
    let path = day.paths.find((p) => p.pathId === item.missed.pathId);
    if (!path) day.paths.push((path = { pathId: item.missed.pathId, items: [] }));
    path.items.push(item);
  }
  return { items, days, yesterday: missed.every((s) => s.day === yesterday) };
}
