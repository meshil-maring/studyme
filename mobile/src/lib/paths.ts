// Learning paths: the shapes of a path, its roadmap, calendar and exercises, and the rules that
// tidy what is read from the database (data/paths.ts). A row may come from another device or a
// newer version of the app, so every reader falls back to a safe value instead of failing.
import type { Difficulty } from './quiz';

export type Level = 'beginner' | 'intermediate' | 'advanced';
export type TargetLevel = Level | 'expert';
export type PathStatus = 'draft' | 'active' | 'paused' | 'completed' | 'archived';
export type NodeKind = 'stage' | 'module' | 'topic' | 'project' | 'milestone';
export type NodeState = 'not_started' | 'in_progress' | 'completed' | 'skipped';
export type NodeOrigin = 'ai' | 'student' | 'adapted';
export type SessionKind = 'learn' | 'practice' | 'quiz' | 'revision' | 'project';
export type SessionStatus = 'planned' | 'done' | 'missed' | 'skipped';
export type ExerciseKind = 'mcq' | 'coding' | 'problem' | 'assignment' | 'mini_project' | 'project';
export type Decision = 'accepted' | 'dismissed';

export const LEVELS: readonly Level[] = ['beginner', 'intermediate', 'advanced'];
export const TARGET_LEVELS: readonly TargetLevel[] = ['beginner', 'intermediate', 'advanced', 'expert'];
export const PATH_STATUSES: readonly PathStatus[] = ['draft', 'active', 'paused', 'completed', 'archived'];
export const NODE_KINDS: readonly NodeKind[] = ['stage', 'module', 'topic', 'project', 'milestone'];
export const NODE_STATES: readonly NodeState[] = ['not_started', 'in_progress', 'completed', 'skipped'];
export const SESSION_KINDS: readonly SessionKind[] = ['learn', 'practice', 'quiz', 'revision', 'project'];
export const SESSION_STATUSES: readonly SessionStatus[] = ['planned', 'done', 'missed', 'skipped'];
export const EXERCISE_KINDS: readonly ExerciseKind[] = ['mcq', 'coding', 'problem', 'assignment', 'mini_project', 'project'];

/** Languages whose code the app runs itself; others get an AI review marked "not run". */
export const RUNNABLE_LANGUAGES = ['javascript', 'python'] as const;

/** When the student can study. Times are local, in minutes after midnight. */
/** A stretch of a day the student studies in, e.g. 11:00–12:00; minutes after midnight. */
export type TimeWindow = { from: number; to: number };

export type Availability = {
  /** 0 = Sunday. */
  days: number[];
  /**
   * When they study on each of those days: one or more times, e.g. 11:00–12:00 and 19:00–20:00.
   * In order, not overlapping. (Paths saved before this had one `from`/`to`; read as one window.)
   */
  windows: TimeWindow[];
  /** Most minutes of study a day (breaks not counted); the app keeps it at the windows' total. */
  minutesPerDay: number;
  /** Break between two sessions, in minutes. */
  breakMinutes: number;
  /** Longest single session, in minutes; longer work is split. */
  maxSessionMinutes: number;
};

export type Preferences = {
  /** e.g. "examples first", "lots of practice"; passed to the AI as the student wrote it. */
  style: string;
  /** Share of time for practice, 0 to 1. Practice is the core, so it starts high. */
  practiceShare: number;
  /** Notes the student gave as a syllabus or source material. */
  sourceNoteIds: string[];
  /** Send a notification before each session. */
  notify: boolean;
  /** The programming language the path is about (lower case), for code exercises; null if none. */
  codeLanguage: string | null;
  /** The student may skip a topic's steps, for a little XP each (lib/path-skip.ts). */
  allowSkip: boolean;
};

/** The steps of a topic a student can skip. */
export const SKIP_STEPS = ['learn', 'practise', 'quiz'] as const;
export type SkipStep = (typeof SKIP_STEPS)[number];
/** The steps skipped, each with when (ISO time). */
export type SkippedSteps = Partial<Record<SkipStep, string>>;

/** What a topic needs for "mastered" (lib/path-mastery.ts). Opening a lesson never counts. */
export type MasteryCriteria = {
  /** Best full quiz attempt, percent. */
  quizPercent: number;
  /** Required exercises must be passed (coding: every hidden test). */
  exercisesPassed: boolean;
  /** A revision check this many days after first passing, at least `revisionPercent`. 0 = none. */
  revisionAfterDays: number;
  revisionPercent: number;
};

export type TopicDetails = {
  /** What to read or watch, in a few words each. */
  material: string[];
  /** Practice to do, in a few words each. */
  activities: string[];
  /** Steps the student skipped (lib/path-skip.ts); left out when there are none. */
  skipped?: SkippedSteps;
};

export type LearningPath = {
  id: string;
  title: string;
  goal: string;
  subject: string;
  level: Level;
  target: TargetLevel;
  availability: Availability;
  preferences: Preferences;
  status: PathStatus;
  folderId: string | null;
  deckId: string | null;
  startDate: string | null;
  endDate: string | null;
  pausedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PathNode = {
  id: string;
  pathId: string;
  parentId: string | null;
  kind: NodeKind;
  position: number;
  title: string;
  description: string;
  objectives: string[];
  prereqIds: string[];
  details: TopicDetails;
  criteria: MasteryCriteria;
  estMinutes: number;
  difficulty: Difficulty;
  state: NodeState;
  noteId: string | null;
  origin: NodeOrigin;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PathSession = {
  id: string;
  pathId: string;
  nodeId: string | null;
  kind: SessionKind;
  /** Local date, YYYY-MM-DD. */
  day: string;
  /** Minutes after midnight. */
  startMinute: number;
  minutes: number;
  status: SessionStatus;
  replacesId: string | null;
  /** The student moved it by hand; rescheduling leaves it where it is. */
  edited: boolean;
  seconds: number;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CodingTest = {
  /** Shown to the student before they try; hidden tests are only run. */
  visible: boolean;
  /** For JavaScript/Python: an expression or call to run, e.g. "add(2, 3)". */
  input: string;
  /** What it must give, as JSON. */
  expected: string;
  /** Shown when it fails, e.g. "an empty list". */
  label?: string;
};

export type ExerciseSpec = {
  /** mcq */
  options?: string[];
  answer?: number;
  /** coding */
  starterCode?: string;
  /** Name of the function the tests call. */
  entry?: string;
  tests?: CodingTest[];
  /** Hidden until asked for. */
  hints?: string[];
  solution?: string;
  /** problem / assignment / projects: what a good answer covers. */
  rubric?: string[];
  explanation?: string;
  /** Coding: the solution was run against the tests in the app and passed them all. False = the
   * language can't be run here, so the exercise is marked by AI review only. */
  verified?: boolean;
  /** What the student has been shown so far: hints (one at a time) and whether the solution. Kept
   * so an attempt after seeing the solution never counts as solved on their own. */
  revealed?: { hints: number; solution: boolean };
};

export type PathExercise = {
  id: string;
  pathId: string;
  nodeId: string;
  kind: ExerciseKind;
  title: string;
  prompt: string;
  language: string | null;
  spec: ExerciseSpec;
  difficulty: Difficulty;
  position: number;
  origin: NodeOrigin;
  createdAt: string;
  updatedAt: string;
};

export type AttemptResult = {
  /** Coding: tests run and passed; false when the language isn't run here. */
  ran?: boolean;
  testsRun?: number;
  testsPassed?: number;
  /** The first failures, for the student and the AI review. */
  failures?: { label: string; expected: string; got: string }[];
  /** AI or rule feedback. */
  feedback?: string;
  error?: string;
};

export type ExerciseAttempt = {
  id: string;
  exerciseId: string;
  pathId: string;
  nodeId: string;
  submission: string;
  result: AttemptResult;
  /** 0 to 1. */
  score: number;
  passed: boolean;
  hintsUsed: number;
  solutionSeen: boolean;
  seconds: number;
  createdAt: string;
};

// --- defaults and tidying -------------------------------------------------------------------

export const DEFAULT_AVAILABILITY: Availability = {
  days: [1, 2, 3, 4, 5],
  windows: [{ from: 18 * 60, to: 19 * 60 }],
  minutesPerDay: 60,
  breakMinutes: 10,
  maxSessionMinutes: 45,
};

/** Most study times in a day. */
export const MAX_WINDOWS = 6;
/** Shortest study time, in minutes. */
export const MIN_WINDOW = 15;

/** Total minutes of a day's study times. */
export const windowsTotal = (windows: TimeWindow[]) => windows.reduce((sum, w) => sum + (w.to - w.from), 0);

/**
 * Study times made safe: whole minutes within the day, at least MIN_WINDOW long, in order, and
 * times that overlap or touch joined into one. At most MAX_WINDOWS.
 */
export function tidyWindows(value: unknown): TimeWindow[] {
  const list = Array.isArray(value) ? value.filter(isObject) : [];
  const windows = list
    .map((w) => {
      const from = intIn(w.from, 0, 24 * 60 - MIN_WINDOW, -1);
      const to = intIn(w.to, MIN_WINDOW, 24 * 60, -1);
      return from >= 0 && to >= from + MIN_WINDOW ? { from, to } : null;
    })
    .filter((w): w is TimeWindow => w !== null)
    .sort((a, b) => a.from - b.from);
  const joined: TimeWindow[] = [];
  for (const w of windows) {
    const last = joined.at(-1);
    if (last && w.from <= last.to) last.to = Math.max(last.to, w.to);
    else joined.push({ ...w });
  }
  return joined.slice(0, MAX_WINDOWS);
}

export const DEFAULT_PREFERENCES: Preferences = { style: '', practiceShare: 0.5, sourceNoteIds: [], notify: true, codeLanguage: null, allowSkip: true };

export const DEFAULT_CRITERIA: MasteryCriteria = { quizPercent: 80, exercisesPassed: true, revisionAfterDays: 3, revisionPercent: 70 };

/** Parses JSON, or gives the fallback for anything unreadable. */
export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    const value = JSON.parse(text) as T | null;
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

/** The value if it is one of the allowed ones, else the fallback. */
export function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A whole number in [min, max], or the fallback. */
function intIn(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

/** A list of non-empty strings, trimmed, at most `max`. */
export function stringList(value: unknown, max = 50): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, max);
}

export function tidyAvailability(value: unknown): Availability {
  const v = isObject(value) ? value : {};
  const d = DEFAULT_AVAILABILITY;
  const days = Array.isArray(v.days) ? [0, 1, 2, 3, 4, 5, 6].filter((day) => (v.days as unknown[]).includes(day)) : d.days;
  // Saved before several study times a day: one from/to, read as one window.
  let windows = tidyWindows(Array.isArray(v.windows) ? v.windows : [{ from: v.from, to: v.to }]);
  if (windows.length === 0) {
    const from = intIn(v.from, 0, 24 * 60 - MIN_WINDOW, d.windows[0].from);
    windows = [{ from, to: Math.min(24 * 60, from + 60) }];
  }
  const total = windowsTotal(windows);
  return {
    days,
    windows,
    minutesPerDay: intIn(v.minutesPerDay, 10, total, Math.min(d.minutesPerDay, total)),
    breakMinutes: intIn(v.breakMinutes, 0, 60, d.breakMinutes),
    maxSessionMinutes: intIn(v.maxSessionMinutes, 10, 240, d.maxSessionMinutes),
  };
}

export function tidyPreferences(value: unknown): Preferences {
  const v = isObject(value) ? value : {};
  const share = typeof v.practiceShare === 'number' && Number.isFinite(v.practiceShare) ? v.practiceShare : DEFAULT_PREFERENCES.practiceShare;
  return {
    style: typeof v.style === 'string' ? v.style.slice(0, 500) : '',
    practiceShare: Math.min(0.8, Math.max(0.2, share)),
    sourceNoteIds: stringList(v.sourceNoteIds, 20),
    notify: v.notify !== false,
    codeLanguage: typeof v.codeLanguage === 'string' && v.codeLanguage.trim() ? v.codeLanguage.trim().toLowerCase().slice(0, 40) : null,
    // Paths made before this, or by a connected AI app, don't say: steps can be skipped.
    allowSkip: v.allowSkip !== false,
  };
}

export function tidyCriteria(value: unknown): MasteryCriteria {
  const v = isObject(value) ? value : {};
  const d = DEFAULT_CRITERIA;
  return {
    quizPercent: intIn(v.quizPercent, 50, 100, d.quizPercent),
    exercisesPassed: typeof v.exercisesPassed === 'boolean' ? v.exercisesPassed : d.exercisesPassed,
    revisionAfterDays: intIn(v.revisionAfterDays, 0, 60, d.revisionAfterDays),
    revisionPercent: intIn(v.revisionPercent, 50, 100, d.revisionPercent),
  };
}

export function tidyDetails(value: unknown): TopicDetails {
  const v = isObject(value) ? value : {};
  const was = isObject(v.skipped) ? v.skipped : {};
  const skipped: SkippedSteps = {};
  for (const step of SKIP_STEPS) {
    const at = was[step];
    if (typeof at === 'string' && Number.isFinite(Date.parse(at))) skipped[step] = at;
  }
  return {
    material: stringList(v.material, 20),
    activities: stringList(v.activities, 20),
    ...(Object.keys(skipped).length > 0 ? { skipped } : {}),
  };
}

export function tidySpec(value: unknown): ExerciseSpec {
  const v = isObject(value) ? value : {};
  const spec: ExerciseSpec = {};
  if (Array.isArray(v.options)) spec.options = stringList(v.options, 8);
  if (typeof v.answer === 'number' && Number.isInteger(v.answer)) spec.answer = v.answer;
  if (typeof v.starterCode === 'string') spec.starterCode = v.starterCode;
  if (typeof v.entry === 'string') spec.entry = v.entry;
  if (Array.isArray(v.tests)) {
    spec.tests = v.tests.filter(isObject).flatMap((t) =>
      typeof t.input === 'string' && typeof t.expected === 'string'
        ? [{ visible: t.visible === true, input: t.input, expected: t.expected, ...(typeof t.label === 'string' ? { label: t.label } : {}) }]
        : [],
    );
  }
  if (Array.isArray(v.hints)) spec.hints = stringList(v.hints, 10);
  if (typeof v.solution === 'string') spec.solution = v.solution;
  if (Array.isArray(v.rubric)) spec.rubric = stringList(v.rubric, 20);
  if (typeof v.explanation === 'string') spec.explanation = v.explanation;
  if (typeof v.verified === 'boolean') spec.verified = v.verified;
  if (isObject(v.revealed)) {
    const r = v.revealed;
    spec.revealed = { hints: typeof r.hints === 'number' && r.hints > 0 ? Math.floor(r.hints) : 0, solution: r.solution === true };
  }
  return spec;
}

export function tidyResult(value: unknown): AttemptResult {
  const v = isObject(value) ? value : {};
  const result: AttemptResult = {};
  if (typeof v.ran === 'boolean') result.ran = v.ran;
  if (typeof v.testsRun === 'number') result.testsRun = v.testsRun;
  if (typeof v.testsPassed === 'number') result.testsPassed = v.testsPassed;
  if (Array.isArray(v.failures)) {
    result.failures = v.failures.filter(isObject).map((f) => ({ label: String(f.label ?? ''), expected: String(f.expected ?? ''), got: String(f.got ?? '') }));
  }
  if (typeof v.feedback === 'string') result.feedback = v.feedback;
  if (typeof v.error === 'string') result.error = v.error;
  return result;
}

// --- the roadmap as a tree ----------------------------------------------------------------------

export type NodeTree = PathNode & { children: NodeTree[] };

const byPosition = (a: PathNode, b: PathNode) => a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/**
 * The roadmap as a tree, each level in order. A node whose parent is missing (not synced yet, or
 * deleted) shows at the top level rather than disappearing.
 */
export function buildTree(nodes: PathNode[]): NodeTree[] {
  const ids = new Set(nodes.map((n) => n.id));
  const children = new Map<string | null, PathNode[]>();
  for (const node of nodes) {
    const parent = node.parentId && ids.has(node.parentId) && node.parentId !== node.id ? node.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), node]);
  }
  const seen = new Set<string>();
  const grow = (parent: string | null): NodeTree[] =>
    (children.get(parent) ?? [])
      .sort(byPosition)
      .filter((n) => !seen.has(n.id) && seen.add(n.id))
      .map((n) => ({ ...n, children: grow(n.id) }));
  const tree = grow(null);
  // Nodes in a loop of parents (only possible from bad data) are never reached from the top: show them there.
  for (const node of nodes.filter((n) => !seen.has(n.id)).sort(byPosition)) {
    seen.add(node.id);
    tree.push({ ...node, children: [] });
  }
  return tree;
}

/** Every node in roadmap order (a parent before its children). */
export function inOrder(tree: NodeTree[]): PathNode[] {
  return tree.flatMap(({ children, ...node }) => [node, ...inOrder(children)]);
}

/** The things to study (topics and projects), in roadmap order. */
export const studyItems = (nodes: PathNode[]): PathNode[] =>
  inOrder(buildTree(nodes)).filter((n) => n.kind === 'topic' || n.kind === 'project');

/** Completion: topics and projects done or skipped out of all. Not the same as mastery. */
export function completion(nodes: PathNode[]): { done: number; skipped: number; total: number; percent: number } {
  const items = nodes.filter((n) => n.kind === 'topic' || n.kind === 'project');
  const done = items.filter((n) => n.state === 'completed').length;
  const skipped = items.filter((n) => n.state === 'skipped').length;
  const counted = items.length - skipped;
  return { done, skipped, total: items.length, percent: counted > 0 ? Math.round((done / counted) * 100) : 0 };
}
