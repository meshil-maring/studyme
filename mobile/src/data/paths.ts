import { randomUUID } from 'expo-crypto';
import type { SQLiteDatabase } from 'expo-sqlite';

import {
  completion,
  DEFAULT_CRITERIA,
  EXERCISE_KINDS,
  LEVELS,
  NODE_KINDS,
  NODE_STATES,
  oneOf,
  parseJson,
  PATH_STATUSES,
  SESSION_KINDS,
  SESSION_STATUSES,
  stringList,
  TARGET_LEVELS,
  tidyAvailability,
  tidyCriteria,
  tidyDetails,
  tidyPreferences,
  tidyResult,
  tidySpec,
  type AttemptResult,
  type Availability,
  type Decision,
  type ExerciseAttempt,
  type ExerciseKind,
  type ExerciseSpec,
  type LearningPath,
  type Level,
  type MasteryCriteria,
  type NodeKind,
  type NodeOrigin,
  type NodeState,
  type PathExercise,
  type PathNode,
  type PathSession,
  type PathStatus,
  type Preferences,
  type SessionKind,
  type SessionStatus,
  type TargetLevel,
  type TopicDetails,
} from '@/lib/paths';
import { dayKey } from '@/lib/dates';
import { planToNodes, type PathPlan } from '@/lib/path-plan';
import type { Difficulty } from '@/lib/quiz';

// Learning paths on the device (db.ts v23), synced like everything else. Rules about what a path
// means (order, schedule, mastery) live in lib/; this file only reads and writes rows.

const DIFFICULTIES: readonly Difficulty[] = ['easy', 'medium', 'hard'];
const ORIGINS: readonly NodeOrigin[] = ['ai', 'student', 'adapted'];

const now = () => new Date().toISOString();
const clip = (text: string | undefined, max: number) => (text ?? '').trim().slice(0, max);
const minutes = (value: number | undefined, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(0, Math.round(value))) : 0;

// --- rows -------------------------------------------------------------------------------------

type PathRow = {
  id: string;
  title: string;
  goal: string;
  subject: string;
  level: string;
  target: string;
  availability: string;
  preferences: string;
  status: string;
  folder_id: string | null;
  deck_id: string | null;
  start_date: string | null;
  end_date: string | null;
  paused_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

type NodeRow = {
  id: string;
  path_id: string;
  parent_id: string | null;
  kind: string;
  position: number;
  title: string;
  description: string;
  objectives: string;
  prereq_ids: string;
  details: string;
  criteria: string;
  est_minutes: number;
  difficulty: string;
  state: string;
  note_id: string | null;
  origin: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
};

type SessionRow = {
  id: string;
  path_id: string;
  node_id: string | null;
  kind: string;
  day: string;
  start_minute: number;
  minutes: number;
  status: string;
  replaces_id: string | null;
  edited: number;
  seconds: number;
  done_at: string | null;
  created_at: string;
  updated_at: string;
};

type ExerciseRow = {
  id: string;
  path_id: string;
  node_id: string;
  kind: string;
  title: string;
  prompt: string;
  language: string | null;
  spec: string;
  difficulty: string;
  position: number;
  origin: string;
  created_at: string;
  updated_at: string;
};

type AttemptRow = {
  id: string;
  exercise_id: string;
  path_id: string;
  node_id: string;
  submission: string;
  result: string;
  score: number;
  passed: number;
  hints_used: number;
  solution_seen: number;
  seconds: number;
  created_at: string;
};

function toPath(row: PathRow): LearningPath {
  return {
    id: row.id,
    title: row.title,
    goal: row.goal,
    subject: row.subject,
    level: oneOf(row.level, LEVELS, 'beginner'),
    target: oneOf(row.target, TARGET_LEVELS, 'intermediate'),
    availability: tidyAvailability(parseJson(row.availability, {})),
    preferences: tidyPreferences(parseJson(row.preferences, {})),
    status: oneOf(row.status, PATH_STATUSES, 'draft'),
    folderId: row.folder_id,
    deckId: row.deck_id,
    startDate: row.start_date,
    endDate: row.end_date,
    pausedAt: row.paused_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toNode(row: NodeRow): PathNode {
  return {
    id: row.id,
    pathId: row.path_id,
    parentId: row.parent_id,
    kind: oneOf(row.kind, NODE_KINDS, 'topic'),
    position: row.position,
    title: row.title,
    description: row.description,
    objectives: stringList(parseJson(row.objectives, [])),
    prereqIds: stringList(parseJson(row.prereq_ids, [])),
    details: tidyDetails(parseJson(row.details, {})),
    criteria: tidyCriteria(parseJson(row.criteria, {})),
    estMinutes: Math.max(0, row.est_minutes),
    difficulty: oneOf(row.difficulty, DIFFICULTIES, 'medium'),
    state: oneOf(row.state, NODE_STATES, 'not_started'),
    noteId: row.note_id,
    origin: oneOf(row.origin, ORIGINS, 'ai'),
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toSession(row: SessionRow): PathSession {
  return {
    id: row.id,
    pathId: row.path_id,
    nodeId: row.node_id,
    kind: oneOf(row.kind, SESSION_KINDS, 'learn'),
    day: row.day,
    startMinute: row.start_minute,
    minutes: row.minutes,
    status: oneOf(row.status, SESSION_STATUSES, 'planned'),
    replacesId: row.replaces_id,
    edited: row.edited === 1,
    seconds: row.seconds,
    doneAt: row.done_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toExercise(row: ExerciseRow): PathExercise {
  return {
    id: row.id,
    pathId: row.path_id,
    nodeId: row.node_id,
    kind: oneOf(row.kind, EXERCISE_KINDS, 'problem'),
    title: row.title,
    prompt: row.prompt,
    language: row.language,
    spec: tidySpec(parseJson(row.spec, {})),
    difficulty: oneOf(row.difficulty, DIFFICULTIES, 'medium'),
    position: row.position,
    origin: oneOf(row.origin, ORIGINS, 'ai'),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toAttempt(row: AttemptRow): ExerciseAttempt {
  return {
    id: row.id,
    exerciseId: row.exercise_id,
    pathId: row.path_id,
    nodeId: row.node_id,
    submission: row.submission,
    result: tidyResult(parseJson(row.result, {})),
    score: Math.min(1, Math.max(0, row.score)),
    passed: row.passed === 1,
    hintsUsed: row.hints_used,
    solutionSeen: row.solution_seen === 1,
    seconds: row.seconds,
    createdAt: row.created_at,
  };
}

// --- paths ------------------------------------------------------------------------------------

export type NewPath = {
  title: string;
  goal: string;
  subject?: string;
  level?: Level;
  target?: TargetLevel;
  availability?: Partial<Availability>;
  preferences?: Partial<Preferences>;
  startDate?: string | null;
  endDate?: string | null;
  folderId?: string | null;
  deckId?: string | null;
  createdBy?: string | null;
};

export async function createPath(db: SQLiteDatabase, input: NewPath): Promise<string> {
  const id = randomUUID();
  const at = now();
  await db.runAsync(
    `INSERT INTO learning_paths (id, title, goal, subject, level, target, availability, preferences, status,
       folder_id, deck_id, start_date, end_date, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)`,
    id,
    clip(input.title, 200) || 'Learning path',
    clip(input.goal, 4000),
    clip(input.subject, 200),
    input.level ?? 'beginner',
    input.target ?? 'intermediate',
    JSON.stringify(tidyAvailability(input.availability ?? {})),
    JSON.stringify(tidyPreferences(input.preferences ?? {})),
    input.folderId ?? null,
    input.deckId ?? null,
    input.startDate ?? null,
    input.endDate ?? null,
    input.createdBy ?? null,
    at,
    at,
  );
  return id;
}

export async function getPath(db: SQLiteDatabase, id: string): Promise<LearningPath | null> {
  const row = await db.getFirstAsync<PathRow>('SELECT * FROM learning_paths WHERE id = ? AND deleted_at IS NULL', id);
  return row ? toPath(row) : null;
}

export type PathSummary = LearningPath & { topics: number; done: number; skipped: number; percent: number };

/** Every path with how far along it is, the most recently changed first. Archived ones last. */
export async function listPaths(db: SQLiteDatabase): Promise<PathSummary[]> {
  const [rows, nodes] = await Promise.all([
    db.getAllAsync<PathRow>('SELECT * FROM learning_paths WHERE deleted_at IS NULL ORDER BY updated_at DESC'),
    db.getAllAsync<NodeRow>(
      `SELECT n.* FROM path_nodes n JOIN learning_paths p ON p.id = n.path_id
        WHERE n.deleted_at IS NULL AND p.deleted_at IS NULL AND n.kind IN ('topic', 'project')`,
    ),
  ]);
  const byPath = new Map<string, PathNode[]>();
  for (const node of nodes.map(toNode)) byPath.set(node.pathId, [...(byPath.get(node.pathId) ?? []), node]);
  return rows
    .map(toPath)
    .map((path) => {
      const c = completion(byPath.get(path.id) ?? []);
      return { ...path, topics: c.total, done: c.done, skipped: c.skipped, percent: c.percent };
    })
    .sort((a, b) => Number(a.status === 'archived') - Number(b.status === 'archived'));
}

export type PathPatch = Partial<
  Pick<LearningPath, 'title' | 'goal' | 'subject' | 'level' | 'target' | 'startDate' | 'endDate' | 'folderId' | 'deckId'> & {
    availability: Partial<Availability>;
    preferences: Partial<Preferences>;
  }
>;

/** Changes a path's goal, level, availability and so on. The roadmap and calendar stay as they are. */
export async function updatePath(db: SQLiteDatabase, id: string, patch: PathPatch): Promise<void> {
  const path = await getPath(db, id);
  if (!path) return;
  await db.runAsync(
    `UPDATE learning_paths SET title = ?, goal = ?, subject = ?, level = ?, target = ?, availability = ?, preferences = ?,
       start_date = ?, end_date = ?, folder_id = ?, deck_id = ?, updated_at = ? WHERE id = ?`,
    patch.title !== undefined ? clip(patch.title, 200) || path.title : path.title,
    patch.goal !== undefined ? clip(patch.goal, 4000) : path.goal,
    patch.subject !== undefined ? clip(patch.subject, 200) : path.subject,
    patch.level ?? path.level,
    patch.target ?? path.target,
    JSON.stringify(tidyAvailability({ ...path.availability, ...patch.availability })),
    JSON.stringify(tidyPreferences({ ...path.preferences, ...patch.preferences })),
    patch.startDate !== undefined ? patch.startDate : path.startDate,
    patch.endDate !== undefined ? patch.endDate : path.endDate,
    patch.folderId !== undefined ? patch.folderId : path.folderId,
    patch.deckId !== undefined ? patch.deckId : path.deckId,
    now(),
    id,
  );
}

/**
 * Starts, pauses, resumes, completes or archives a path. Pausing remembers when, for rescheduling;
 * finishing remembers when, for the day its XP is earned on (data/analytics.ts).
 */
export async function setPathStatus(db: SQLiteDatabase, id: string, status: PathStatus, when: Date = new Date()): Promise<void> {
  const at = when.toISOString();
  await db.runAsync(
    `UPDATE learning_paths SET status = ?,
       paused_at = CASE WHEN ? = 'paused' THEN COALESCE(paused_at, ?) ELSE NULL END,
       start_date = CASE WHEN ? = 'active' THEN COALESCE(start_date, ?) ELSE start_date END,
       completed_at = CASE WHEN ? = 'completed' AND (status != 'completed' OR completed_at IS NULL) THEN ? ELSE completed_at END,
       updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
    status,
    status,
    at,
    status,
    dayKey(when),
    status,
    at,
    at,
    id,
  );
}

/** Deletes a path with its roadmap, calendar and exercises (trigger, db.ts v23). Its notes and deck stay. */
export async function deletePath(db: SQLiteDatabase, id: string): Promise<void> {
  const at = now();
  await db.runAsync('UPDATE learning_paths SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', at, at, id);
}

// --- roadmap nodes ----------------------------------------------------------------------------

export type NewNode = {
  /** Give ids to link parents and prerequisites within one batch; made up when left out. */
  id?: string;
  parentId?: string | null;
  kind: NodeKind;
  position?: number;
  title: string;
  description?: string;
  objectives?: string[];
  prereqIds?: string[];
  details?: Partial<TopicDetails>;
  criteria?: Partial<MasteryCriteria>;
  estMinutes?: number;
  difficulty?: Difficulty;
  origin?: NodeOrigin;
};

/** Adds roadmap nodes in one go; returns their ids in the same order. */
export async function addNodes(db: SQLiteDatabase, pathId: string, nodes: NewNode[]): Promise<string[]> {
  const at = now();
  const ids = nodes.map((n) => n.id ?? randomUUID());
  await db.withTransactionAsync(async () => {
    for (const [i, node] of nodes.entries()) {
      await db.runAsync(
        `INSERT INTO path_nodes (id, path_id, parent_id, kind, position, title, description, objectives, prereq_ids,
           details, criteria, est_minutes, difficulty, origin, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ids[i],
        pathId,
        node.parentId ?? null,
        node.kind,
        node.position ?? i,
        clip(node.title, 200) || 'Untitled',
        clip(node.description, 4000),
        JSON.stringify(stringList(node.objectives, 20)),
        JSON.stringify(stringList(node.prereqIds, 50)),
        JSON.stringify(tidyDetails(node.details ?? {})),
        JSON.stringify(tidyCriteria({ ...DEFAULT_CRITERIA, ...node.criteria })),
        minutes(node.estMinutes, 100 * 60),
        node.difficulty ?? 'medium',
        node.origin ?? 'ai',
        at,
        at,
      );
    }
  });
  return ids;
}

export async function listNodes(db: SQLiteDatabase, pathId: string): Promise<PathNode[]> {
  const rows = await db.getAllAsync<NodeRow>(
    'SELECT * FROM path_nodes WHERE path_id = ? AND deleted_at IS NULL ORDER BY position, created_at',
    pathId,
  );
  return rows.map(toNode);
}

export async function getNode(db: SQLiteDatabase, id: string): Promise<PathNode | null> {
  const row = await db.getFirstAsync<NodeRow>('SELECT * FROM path_nodes WHERE id = ? AND deleted_at IS NULL', id);
  return row ? toNode(row) : null;
}

export type NodePatch = Partial<
  Pick<PathNode, 'parentId' | 'position' | 'title' | 'description' | 'objectives' | 'prereqIds' | 'estMinutes' | 'difficulty' | 'noteId'> & {
    details: Partial<TopicDetails>;
    criteria: Partial<MasteryCriteria>;
  }
>;

/** Edits a node. Its state (progress) only changes through setNodeState. */
export async function updateNode(db: SQLiteDatabase, id: string, patch: NodePatch): Promise<void> {
  const node = await getNode(db, id);
  if (!node) return;
  await db.runAsync(
    `UPDATE path_nodes SET parent_id = ?, position = ?, title = ?, description = ?, objectives = ?, prereq_ids = ?,
       details = ?, criteria = ?, est_minutes = ?, difficulty = ?, note_id = ?, updated_at = ? WHERE id = ?`,
    patch.parentId !== undefined ? patch.parentId : node.parentId,
    patch.position ?? node.position,
    patch.title !== undefined ? clip(patch.title, 200) || node.title : node.title,
    patch.description !== undefined ? clip(patch.description, 4000) : node.description,
    JSON.stringify(patch.objectives ? stringList(patch.objectives, 20) : node.objectives),
    JSON.stringify(patch.prereqIds ? stringList(patch.prereqIds, 50).filter((p) => p !== id) : node.prereqIds),
    JSON.stringify(tidyDetails({ ...node.details, ...patch.details })),
    JSON.stringify(tidyCriteria({ ...node.criteria, ...patch.criteria })),
    patch.estMinutes !== undefined ? minutes(patch.estMinutes, 100 * 60) : node.estMinutes,
    patch.difficulty ?? node.difficulty,
    patch.noteId !== undefined ? patch.noteId : node.noteId,
    now(),
    id,
  );
}

/**
 * Moves a node on: started, completed, skipped, or back to not started (to revisit it). Keeps the
 * first start time. Completing only says the work was done; mastery is measured (lib/path-mastery.ts).
 */
export async function setNodeState(db: SQLiteDatabase, id: string, state: NodeState): Promise<void> {
  const at = now();
  await db.runAsync(
    `UPDATE path_nodes SET state = ?,
       started_at = CASE WHEN ? IN ('in_progress', 'completed') THEN COALESCE(started_at, ?) ELSE started_at END,
       completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, ?) ELSE NULL END,
       updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
    state,
    state,
    at,
    state,
    at,
    at,
    id,
  );
}

/**
 * Removes a node and everything under it, with their exercises and sessions still to come
 * (trigger, db.ts v23). Done sessions and attempts stay as history. Other nodes that needed it
 * first no longer do.
 */
export async function deleteNode(db: SQLiteDatabase, id: string): Promise<void> {
  const node = await getNode(db, id);
  if (!node) return;
  const all = await listNodes(db, node.pathId);
  const gone = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const n of all) {
      if (n.parentId && gone.has(n.parentId) && !gone.has(n.id)) {
        gone.add(n.id);
        grew = true;
      }
    }
  }
  const at = now();
  await db.withTransactionAsync(async () => {
    for (const nodeId of gone) {
      await db.runAsync('UPDATE path_nodes SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', at, at, nodeId);
    }
    for (const n of all) {
      if (gone.has(n.id) || !n.prereqIds.some((p) => gone.has(p))) continue;
      await db.runAsync(
        'UPDATE path_nodes SET prereq_ids = ?, updated_at = ? WHERE id = ?',
        JSON.stringify(n.prereqIds.filter((p) => !gone.has(p))),
        at,
        n.id,
      );
    }
  });
}

/**
 * Saves the roadmap the student accepted for a new path. A path that already has a roadmap is
 * refused: replacing one must keep the progress in it, which is a separate, careful step.
 * Takes the plan's name when the path has none yet, and remembers the programming language.
 */
export async function savePlan(db: SQLiteDatabase, pathId: string, plan: PathPlan): Promise<string[]> {
  const path = await getPath(db, pathId);
  if (!path) throw new Error('That learning path no longer exists.');
  const existing = await db.getFirstAsync<{ n: number }>('SELECT COUNT(*) AS n FROM path_nodes WHERE path_id = ? AND deleted_at IS NULL', pathId);
  if ((existing?.n ?? 0) > 0) throw new Error('This path already has a roadmap.');
  const ids = await addNodes(db, pathId, planToNodes(plan));
  await updatePath(db, pathId, {
    title: path.title === 'Learning path' && plan.title ? plan.title : undefined,
    preferences: { codeLanguage: plan.language },
  });
  return ids;
}

// --- calendar sessions ------------------------------------------------------------------------

export type NewSession = {
  id?: string;
  nodeId?: string | null;
  kind: SessionKind;
  day: string;
  startMinute: number;
  minutes: number;
  replacesId?: string | null;
};

export async function addSessions(db: SQLiteDatabase, pathId: string, sessions: NewSession[]): Promise<string[]> {
  const at = now();
  const ids = sessions.map((s) => s.id ?? randomUUID());
  await db.withTransactionAsync(async () => {
    for (const [i, s] of sessions.entries()) {
      await db.runAsync(
        `INSERT INTO path_sessions (id, path_id, node_id, kind, day, start_minute, minutes, replaces_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ids[i],
        pathId,
        s.nodeId ?? null,
        s.kind,
        s.day,
        minutes(s.startMinute, 24 * 60 - 1),
        minutes(s.minutes, 24 * 60),
        s.replacesId ?? null,
        at,
        at,
      );
    }
  });
  return ids;
}

/** A path's sessions, in time order; between two days (inclusive) when given. */
export async function listSessions(db: SQLiteDatabase, pathId: string, range?: { from: string; to: string }): Promise<PathSession[]> {
  const rows = range
    ? await db.getAllAsync<SessionRow>(
        `SELECT * FROM path_sessions WHERE path_id = ? AND deleted_at IS NULL AND day BETWEEN ? AND ?
          ORDER BY day, start_minute`,
        pathId,
        range.from,
        range.to,
      )
    : await db.getAllAsync<SessionRow>(
        'SELECT * FROM path_sessions WHERE path_id = ? AND deleted_at IS NULL ORDER BY day, start_minute',
        pathId,
      );
  return rows.map(toSession);
}

/** Every active path's sessions between two days, for the calendar and "today". */
export async function listActiveSessions(db: SQLiteDatabase, from: string, to: string): Promise<PathSession[]> {
  const rows = await db.getAllAsync<SessionRow>(
    `SELECT s.* FROM path_sessions s JOIN learning_paths p ON p.id = s.path_id
      WHERE s.deleted_at IS NULL AND p.deleted_at IS NULL AND p.status = 'active' AND s.day BETWEEN ? AND ?
      ORDER BY s.day, s.start_minute`,
    from,
    to,
  );
  return rows.map(toSession);
}

export async function getSession(db: SQLiteDatabase, id: string): Promise<PathSession | null> {
  const row = await db.getFirstAsync<SessionRow>('SELECT * FROM path_sessions WHERE id = ? AND deleted_at IS NULL', id);
  return row ? toSession(row) : null;
}

/** The student moves or resizes a session still to come. Rescheduling leaves it where they put it. */
export async function moveSession(db: SQLiteDatabase, id: string, to: { day: string; startMinute: number; minutes?: number }): Promise<void> {
  await db.runAsync(
    `UPDATE path_sessions SET day = ?, start_minute = ?, minutes = COALESCE(?, minutes), edited = 1, updated_at = ?
      WHERE id = ? AND deleted_at IS NULL AND status = 'planned'`,
    to.day,
    minutes(to.startMinute, 24 * 60 - 1),
    to.minutes === undefined ? null : minutes(to.minutes, 24 * 60),
    now(),
    id,
  );
}

/** Records a studied session and the time spent on it (added up if studied in several goes). */
export async function finishSession(db: SQLiteDatabase, id: string, seconds: number): Promise<void> {
  const at = now();
  await db.runAsync(
    `UPDATE path_sessions SET status = 'done', seconds = seconds + ?, done_at = COALESCE(done_at, ?), updated_at = ?
      WHERE id = ? AND deleted_at IS NULL`,
    Math.max(0, Math.round(seconds)),
    at,
    at,
    id,
  );
}

/** Marks a session missed or skipped. A done session stays done: history isn't rewritten. */
export async function markSession(db: SQLiteDatabase, id: string, status: Extract<SessionStatus, 'missed' | 'skipped'>): Promise<void> {
  await db.runAsync(
    `UPDATE path_sessions SET status = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL AND status = 'planned'`,
    status,
    now(),
    id,
  );
}

/**
 * Removes planned sessions so the schedule can be made again (for a path, from a day on). Sessions
 * the student moved by hand stay unless `includeEdited`; done, missed and skipped ones always stay.
 */
export async function clearPlannedSessions(db: SQLiteDatabase, pathId: string, fromDay: string, includeEdited = false): Promise<number> {
  const at = now();
  const result = await db.runAsync(
    `UPDATE path_sessions SET deleted_at = ?, updated_at = ?
      WHERE path_id = ? AND deleted_at IS NULL AND status = 'planned' AND day >= ? AND (? = 1 OR edited = 0)`,
    at,
    at,
    pathId,
    fromDay,
    includeEdited ? 1 : 0,
  );
  return result.changes;
}

/** Removes planned sessions by id (e.g. ones made obsolete by a new schedule). Others are history and stay. */
export async function removePlannedSessions(db: SQLiteDatabase, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const at = now();
  await db.withTransactionAsync(async () => {
    for (const id of ids) {
      await db.runAsync(
        "UPDATE path_sessions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL AND status = 'planned'",
        at,
        at,
        id,
      );
    }
  });
}

// --- exercises and attempts -------------------------------------------------------------------

export type NewExercise = {
  kind: ExerciseKind;
  title: string;
  prompt: string;
  language?: string | null;
  spec?: ExerciseSpec;
  difficulty?: Difficulty;
  position?: number;
  origin?: NodeOrigin;
};

export async function addExercises(db: SQLiteDatabase, pathId: string, nodeId: string, exercises: NewExercise[]): Promise<string[]> {
  const at = now();
  const ids = exercises.map(() => randomUUID());
  const start = (await db.getFirstAsync<{ n: number | null }>(
    'SELECT MAX(position) + 1 AS n FROM path_exercises WHERE node_id = ? AND deleted_at IS NULL',
    nodeId,
  ))?.n ?? 0;
  await db.withTransactionAsync(async () => {
    for (const [i, e] of exercises.entries()) {
      await db.runAsync(
        `INSERT INTO path_exercises (id, path_id, node_id, kind, title, prompt, language, spec, difficulty, position, origin, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ids[i],
        pathId,
        nodeId,
        e.kind,
        clip(e.title, 200) || 'Exercise',
        clip(e.prompt, 20_000),
        e.language ? e.language.toLowerCase() : null,
        JSON.stringify(tidySpec(e.spec ?? {})),
        e.difficulty ?? 'medium',
        e.position ?? start + i,
        e.origin ?? 'ai',
        at,
        at,
      );
    }
  });
  return ids;
}

export async function getExercise(db: SQLiteDatabase, id: string): Promise<PathExercise | null> {
  const row = await db.getFirstAsync<ExerciseRow>('SELECT * FROM path_exercises WHERE id = ? AND deleted_at IS NULL', id);
  return row ? toExercise(row) : null;
}

/** A topic's exercises in order, or a whole path's. */
export async function listExercises(db: SQLiteDatabase, by: { nodeId: string } | { pathId: string }): Promise<PathExercise[]> {
  const [column, value] = 'nodeId' in by ? ['node_id', by.nodeId] : ['path_id', by.pathId];
  const rows = await db.getAllAsync<ExerciseRow>(
    `SELECT * FROM path_exercises WHERE ${column} = ? AND deleted_at IS NULL ORDER BY position, created_at`,
    value,
  );
  return rows.map(toExercise);
}

export async function deleteExercise(db: SQLiteDatabase, id: string): Promise<void> {
  const at = now();
  await db.runAsync('UPDATE path_exercises SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', at, at, id);
}

export type NewAttempt = {
  exerciseId: string;
  submission: string;
  result: AttemptResult;
  score: number;
  passed: boolean;
  hintsUsed?: number;
  solutionSeen?: boolean;
  seconds?: number;
};

/** Saves an attempt at an exercise. Attempts are only ever added, never changed. */
export async function saveExerciseAttempt(db: SQLiteDatabase, input: NewAttempt): Promise<string> {
  const exercise = await getExercise(db, input.exerciseId);
  if (!exercise) throw new Error('That exercise no longer exists.');
  const id = randomUUID();
  const at = now();
  await db.runAsync(
    `INSERT INTO exercise_attempts (id, exercise_id, path_id, node_id, submission, result, score, passed, hints_used,
       solution_seen, seconds, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    exercise.id,
    exercise.pathId,
    exercise.nodeId,
    input.submission.slice(0, 100_000),
    JSON.stringify(tidyResult(input.result)),
    Math.min(1, Math.max(0, input.score)),
    input.passed ? 1 : 0,
    Math.max(0, input.hintsUsed ?? exercise.spec.revealed?.hints ?? 0),
    input.solutionSeen || exercise.spec.revealed?.solution ? 1 : 0,
    Math.max(0, Math.round(input.seconds ?? 0)),
    at,
    at,
  );
  return id;
}

/**
 * Attempts newest first: at one exercise, on one topic, or in a whole path. Ones saved in the same millisecond
 * come newest first by the order this device stored them (rowid, which a sync's upsert keeps), not by id.
 */
export async function listExerciseAttempts(
  db: SQLiteDatabase,
  by: { exerciseId: string } | { nodeId: string } | { pathId: string },
): Promise<ExerciseAttempt[]> {
  const [column, value] =
    'exerciseId' in by ? ['exercise_id', by.exerciseId] : 'nodeId' in by ? ['node_id', by.nodeId] : ['path_id', by.pathId];
  const rows = await db.getAllAsync<AttemptRow>(
    `SELECT * FROM exercise_attempts WHERE ${column} = ? AND deleted_at IS NULL ORDER BY created_at DESC, rowid DESC`,
    value,
  );
  return rows.map(toAttempt);
}

/**
 * Records that the student was shown another hint, or the solution. It only ever grows: a hint
 * seen can't be unseen.
 */
/** Replaces an exercise's spec (e.g. once its solution has been checked by running it). */
export async function setExerciseSpec(db: SQLiteDatabase, id: string, spec: ExerciseSpec): Promise<void> {
  await db.runAsync('UPDATE path_exercises SET spec = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', JSON.stringify(tidySpec(spec)), now(), id);
}

export async function recordReveal(db: SQLiteDatabase, exerciseId: string, reveal: { hint?: true; solution?: true }): Promise<void> {
  const exercise = await getExercise(db, exerciseId);
  if (!exercise) return;
  const was = exercise.spec.revealed ?? { hints: 0, solution: false };
  const revealed = {
    hints: Math.min(exercise.spec.hints?.length ?? 0, was.hints + (reveal.hint ? 1 : 0)),
    solution: was.solution || reveal.solution === true,
  };
  await db.runAsync(
    'UPDATE path_exercises SET spec = ?, updated_at = ? WHERE id = ?',
    JSON.stringify({ ...exercise.spec, revealed }),
    now(),
    exerciseId,
  );
}

/**
 * Starts an exercise again on the student's own: hints and the solution are hidden again, so the
 * next attempt that passes counts as solved alone. Earlier attempts stay as they were.
 */
export async function retryExercise(db: SQLiteDatabase, exerciseId: string): Promise<void> {
  const exercise = await getExercise(db, exerciseId);
  if (!exercise) return;
  await db.runAsync(
    'UPDATE path_exercises SET spec = ?, updated_at = ? WHERE id = ?',
    JSON.stringify({ ...exercise.spec, revealed: { hints: 0, solution: false } }),
    now(),
    exerciseId,
  );
}

/**
 * Adds AI feedback to an attempt after it was saved. Only the feedback text changes; the score
 * and whether it passed never do.
 */
export async function setAttemptFeedback(db: SQLiteDatabase, attemptId: string, feedback: string): Promise<void> {
  const row = await db.getFirstAsync<{ result: string }>('SELECT result FROM exercise_attempts WHERE id = ?', attemptId);
  if (!row) return;
  const result = { ...tidyResult(parseJson(row.result, {})), feedback: feedback.slice(0, 6000) };
  await db.runAsync('UPDATE exercise_attempts SET result = ?, updated_at = ? WHERE id = ?', JSON.stringify(result), now(), attemptId);
}

// --- answers to recommendations ---------------------------------------------------------------

export async function decide(db: SQLiteDatabase, pathId: string, recKey: string, decision: Decision): Promise<void> {
  const at = now();
  await db.runAsync(
    `INSERT INTO path_decisions (id, path_id, rec_key, decision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET decision = excluded.decision, updated_at = excluded.updated_at, deleted_at = NULL`,
    `${pathId}:${recKey}`,
    pathId,
    recKey,
    decision,
    at,
    at,
  );
}

/** recommendation key → the student's answer. */
export async function listDecisions(db: SQLiteDatabase, pathId: string): Promise<Map<string, Decision>> {
  const rows = await db.getAllAsync<{ rec_key: string; decision: string }>(
    'SELECT rec_key, decision FROM path_decisions WHERE path_id = ? AND deleted_at IS NULL',
    pathId,
  );
  return new Map(rows.map((r) => [r.rec_key, r.decision === 'accepted' ? 'accepted' : 'dismissed']));
}
