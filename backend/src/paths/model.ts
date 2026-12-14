// Learning paths as the app stores them (mobile/src/lib/paths.ts and data/paths.ts): the shapes,
// the rules that tidy a row read from the database, and the roadmap as a tree. The server keeps
// each record as the app's own SQLite row in synced_rows, so rows written here must look exactly
// like the ones the app writes. A row may come from another device or a newer version of the
// app, so every reader falls back to a safe value instead of failing.

export type Level = 'beginner' | 'intermediate' | 'advanced';
export type TargetLevel = Level | 'expert';
export type Difficulty = 'easy' | 'medium' | 'hard';
export type PathStatus = 'draft' | 'active' | 'paused' | 'completed' | 'archived';
export type NodeKind = 'stage' | 'module' | 'topic' | 'project' | 'milestone';
export type NodeState = 'not_started' | 'in_progress' | 'completed' | 'skipped';
export type NodeOrigin = 'ai' | 'student' | 'adapted';
export type SessionKind = 'learn' | 'practice' | 'quiz' | 'revision' | 'project';
export type SessionStatus = 'planned' | 'done' | 'missed' | 'skipped';
export type ExerciseKind = 'mcq' | 'coding' | 'problem' | 'assignment' | 'mini_project' | 'project';

export const LEVELS: readonly Level[] = ['beginner', 'intermediate', 'advanced'];
export const TARGET_LEVELS: readonly TargetLevel[] = ['beginner', 'intermediate', 'advanced', 'expert'];
export const PATH_STATUSES: readonly PathStatus[] = ['draft', 'active', 'paused', 'completed', 'archived'];
export const NODE_KINDS: readonly NodeKind[] = ['stage', 'module', 'topic', 'project', 'milestone'];
export const NODE_STATES: readonly NodeState[] = ['not_started', 'in_progress', 'completed', 'skipped'];
export const SESSION_KINDS: readonly SessionKind[] = ['learn', 'practice', 'quiz', 'revision', 'project'];
export const SESSION_STATUSES: readonly SessionStatus[] = ['planned', 'done', 'missed', 'skipped'];
const DIFFICULTIES: readonly Difficulty[] = ['easy', 'medium', 'hard'];

/** Languages whose code the app runs itself (and so checks coding exercises by running them). */
export const RUNNABLE_LANGUAGES = ['javascript', 'python'] as const;

/** A stretch of a day the student studies in, e.g. 11:00–12:00; minutes after midnight. */
export type TimeWindow = { from: number; to: number };

export type Availability = {
  /** 0 = Sunday. */
  days: number[];
  windows: TimeWindow[];
  /** Most minutes of study a day (breaks not counted). */
  minutesPerDay: number;
  /** Break between two sessions, in minutes. */
  breakMinutes: number;
  /** Longest single session, in minutes; longer work is split. */
  maxSessionMinutes: number;
};

export type Preferences = {
  style: string;
  practiceShare: number;
  sourceNoteIds: string[];
  notify: boolean;
  codeLanguage: string | null;
};

export type MasteryCriteria = { quizPercent: number; exercisesPassed: boolean; revisionAfterDays: number; revisionPercent: number };
/** The steps of a topic a student can skip (in the app), and the ones skipped, each with when. */
export const SKIP_STEPS = ['learn', 'practise', 'quiz'] as const;
export type SkipStep = (typeof SKIP_STEPS)[number];
export type SkippedSteps = Partial<Record<SkipStep, string>>;

export type TopicDetails = {
  material: string[];
  activities: string[];
  /** Steps the student skipped (./skip.ts); left out when there are none. */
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
  day: string;
  startMinute: number;
  minutes: number;
  status: SessionStatus;
  replacesId: string | null;
  edited: boolean;
  seconds: number;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ExerciseSpec = {
  options?: string[];
  answer?: number;
  starterCode?: string;
  entry?: string;
  tests?: { visible: boolean; input: string; expected: string; label?: string }[];
  hints?: string[];
  solution?: string;
  rubric?: string[];
  explanation?: string;
  verified?: boolean;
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

export type ExerciseAttempt = {
  id: string;
  exerciseId: string;
  pathId: string;
  nodeId: string;
  score: number;
  passed: boolean;
  hintsUsed: number;
  solutionSeen: boolean;
  seconds: number;
  createdAt: string;
};

// --- defaults and tidying (same rules as the app) ----------------------------------------------

export const DEFAULT_AVAILABILITY: Availability = {
  days: [1, 2, 3, 4, 5],
  windows: [{ from: 18 * 60, to: 19 * 60 }],
  minutesPerDay: 60,
  breakMinutes: 10,
  maxSessionMinutes: 45,
};
export const MAX_WINDOWS = 6;
export const MIN_WINDOW = 15;
export const DEFAULT_PREFERENCES: Preferences = { style: '', practiceShare: 0.5, sourceNoteIds: [], notify: true, codeLanguage: null };
export const DEFAULT_CRITERIA: MasteryCriteria = { quizPercent: 80, exercisesPassed: true, revisionAfterDays: 3, revisionPercent: 70 };

export const windowsTotal = (windows: TimeWindow[]) => windows.reduce((sum, w) => sum + (w.to - w.from), 0);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function intIn(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

export function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== 'string' || !text) return fallback;
  try {
    const value = JSON.parse(text) as T | null;
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function stringList(value: unknown, max = 50): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, max);
}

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

export function tidyAvailability(value: unknown): Availability {
  const v = isObject(value) ? value : {};
  const d = DEFAULT_AVAILABILITY;
  const days = Array.isArray(v.days) ? [0, 1, 2, 3, 4, 5, 6].filter((day) => (v.days as unknown[]).includes(day)) : d.days;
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

// --- rows → objects --------------------------------------------------------------------------

type RowData = Record<string, unknown>;
const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const strOrNull = (v: unknown) => (typeof v === 'string' && v ? v : null);
const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : fallback);

export function toPath(r: RowData): LearningPath {
  return {
    id: str(r.id),
    title: str(r.title),
    goal: str(r.goal),
    subject: str(r.subject),
    level: oneOf(r.level, LEVELS, 'beginner'),
    target: oneOf(r.target, TARGET_LEVELS, 'intermediate'),
    availability: tidyAvailability(parseJson(r.availability, {})),
    preferences: tidyPreferences(parseJson(r.preferences, {})),
    status: oneOf(r.status, PATH_STATUSES, 'draft'),
    folderId: strOrNull(r.folder_id),
    deckId: strOrNull(r.deck_id),
    startDate: strOrNull(r.start_date),
    endDate: strOrNull(r.end_date),
    pausedAt: strOrNull(r.paused_at),
    createdBy: strOrNull(r.created_by),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

export function toNode(r: RowData): PathNode {
  return {
    id: str(r.id),
    pathId: str(r.path_id),
    parentId: strOrNull(r.parent_id),
    kind: oneOf(r.kind, NODE_KINDS, 'topic'),
    position: num(r.position),
    title: str(r.title),
    description: str(r.description),
    objectives: stringList(parseJson(r.objectives, [])),
    prereqIds: stringList(parseJson(r.prereq_ids, [])),
    details: tidyDetails(parseJson(r.details, {})),
    criteria: tidyCriteria(parseJson(r.criteria, {})),
    estMinutes: num(r.est_minutes),
    difficulty: oneOf(r.difficulty, DIFFICULTIES, 'medium'),
    state: oneOf(r.state, NODE_STATES, 'not_started'),
    noteId: strOrNull(r.note_id),
    origin: oneOf(r.origin, ['ai', 'student', 'adapted'] as const, 'ai'),
    startedAt: strOrNull(r.started_at),
    completedAt: strOrNull(r.completed_at),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

export function toSession(r: RowData): PathSession {
  return {
    id: str(r.id),
    pathId: str(r.path_id),
    nodeId: strOrNull(r.node_id),
    kind: oneOf(r.kind, SESSION_KINDS, 'learn'),
    day: str(r.day),
    startMinute: num(r.start_minute),
    minutes: num(r.minutes),
    status: oneOf(r.status, SESSION_STATUSES, 'planned'),
    replacesId: strOrNull(r.replaces_id),
    edited: num(r.edited) === 1 || r.edited === true,
    seconds: num(r.seconds),
    doneAt: strOrNull(r.done_at),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

export function toExercise(r: RowData): PathExercise {
  const spec = parseJson<RowData>(r.spec, {});
  return {
    id: str(r.id),
    pathId: str(r.path_id),
    nodeId: str(r.node_id),
    kind: oneOf(r.kind, ['mcq', 'coding', 'problem', 'assignment', 'mini_project', 'project'] as const, 'problem'),
    title: str(r.title),
    prompt: str(r.prompt),
    language: strOrNull(r.language),
    spec: isObject(spec) ? (spec as ExerciseSpec) : {},
    difficulty: oneOf(r.difficulty, DIFFICULTIES, 'medium'),
    position: num(r.position),
    origin: oneOf(r.origin, ['ai', 'student', 'adapted'] as const, 'ai'),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

export function toAttempt(r: RowData): ExerciseAttempt {
  return {
    id: str(r.id),
    exerciseId: str(r.exercise_id),
    pathId: str(r.path_id),
    nodeId: str(r.node_id),
    score: num(r.score),
    passed: num(r.passed) === 1 || r.passed === true,
    hintsUsed: num(r.hints_used),
    solutionSeen: num(r.solution_seen) === 1 || r.solution_seen === true,
    seconds: num(r.seconds),
    createdAt: str(r.created_at),
  };
}

// --- the roadmap as a tree ----------------------------------------------------------------------

export type NodeTree = PathNode & { children: NodeTree[] };

const byPosition = (a: PathNode, b: PathNode) => a.position - b.position || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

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
  for (const node of nodes.filter((n) => !seen.has(n.id)).sort(byPosition)) {
    seen.add(node.id);
    tree.push({ ...node, children: [] });
  }
  return tree;
}

export function inOrder(tree: NodeTree[]): PathNode[] {
  return tree.flatMap(({ children, ...node }) => [node, ...inOrder(children)]);
}

export const studyItems = (nodes: PathNode[]): PathNode[] =>
  inOrder(buildTree(nodes)).filter((n) => n.kind === 'topic' || n.kind === 'project');

export function completion(nodes: PathNode[]): { done: number; skipped: number; total: number; percent: number } {
  const items = nodes.filter((n) => n.kind === 'topic' || n.kind === 'project');
  const done = items.filter((n) => n.state === 'completed').length;
  const skipped = items.filter((n) => n.state === 'skipped').length;
  const counted = items.length - skipped;
  return { done, skipped, total: items.length, percent: counted > 0 ? Math.round((done / counted) * 100) : 0 };
}
