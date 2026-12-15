// Reads everything the statistics are worked out from, in one go (lib/ does the working out).
import type { SQLiteDatabase } from 'expo-sqlite';

import { listActivity, type DayActivity } from '@/data/activity';
import { listGoals } from '@/data/goals';
import type { Rating } from '@/data/types';
import { XP } from '@/lib/achievements';
import { dayKey } from '@/lib/dates';
import type { GoalChange } from '@/lib/goals';
import { mendLatex } from '@/lib/math-text';
import { isSkipped } from '@/lib/path-skip';
import { parseJson, SKIP_STEPS, tidyDetails, type SkipStep } from '@/lib/paths';

export type Review = { cardId: string; deckId: string; day: string; hour: number; rating: Rating };
export type TimeSpent = {
  id: string;
  type: 'session' | 'reading';
  day: string;
  hour: number;
  startedAt: string;
  deckId: string | null;
  noteId: string | null;
  seconds: number;
  /** The learning path it was spent on, if any. */
  pathId: string | null;
};
export type CardInfo = { id: string; deckId: string; front: string; createdDay: string; deleted: boolean };
export type DeckInfo = { id: string; name: string; deleted: boolean; studySeconds: number };
/**
 * Something done besides cards and time, for experience points: a quiz finished (`percent`), an
 * exercise solved without seeing the solution (`difficulty`), a path topic or project completed,
 * a planned path session done, a whole path finished. Or one lost: a planned session missed (and not
 * made up for since), or a `step` of a path topic skipped (and not done since).
 */
export type Win = {
  kind: 'quiz' | 'exercise' | 'topic' | 'project' | 'session' | 'path' | 'missed' | 'skipped';
  /** The quiz, exercise, topic, session or path. */
  id: string;
  /** The learning path it belongs to, if any. */
  pathId?: string | null;
  day: string;
  percent?: number;
  difficulty?: string;
  step?: SkipStep;
};

export type StudyData = {
  activity: Map<string, DayActivity>;
  /** Oldest first. */
  reviews: Review[];
  /** Oldest first. */
  time: TimeSpent[];
  goals: GoalChange[];
  /** Includes deleted cards and decks, so old history can still be counted and named. */
  cards: CardInfo[];
  decks: DeckInfo[];
  /** The top-level folder each note is in ('' = none). */
  noteFolders: Map<string, string>;
  /** Oldest first. Kept once earned, even if what earned it is deleted later. */
  wins: Win[];
  /** Each learning path's flashcard deck. */
  pathDecks: Map<string, string>;
};

export async function loadStudyData(db: SQLiteDatabase): Promise<StudyData> {
  const [activity, reviews, time, goals, cards, decks, notes, folders, wins, pathDecks] = await Promise.all([
    listActivity(db),
    db.getAllAsync<Review>(
      `SELECT card_id AS cardId, deck_id AS deckId, day, hour, rating FROM study_events
       WHERE type = 'review' AND rating IN ('hard', 'ok', 'easy') ORDER BY occurred_at ASC, id ASC`,
    ),
    db.getAllAsync<TimeSpent>(
      `SELECT id, type, day, hour, occurred_at AS startedAt, deck_id AS deckId, note_id AS noteId, seconds,
              CASE WHEN json_valid(data) THEN json_extract(data, '$.pathId') END AS pathId
       FROM study_events WHERE type IN ('session', 'reading') ORDER BY occurred_at ASC, id ASC`,
    ),
    listGoals(db),
    db.getAllAsync<{ id: string; deck_id: string; front: string; created_at: string; deleted_at: string | null }>(
      'SELECT id, deck_id, front, created_at, deleted_at FROM cards',
    ),
    db.getAllAsync<{ id: string; name: string; deleted_at: string | null; study_seconds: number }>(
      'SELECT id, name, deleted_at, study_seconds FROM decks ORDER BY created_at ASC',
    ),
    db.getAllAsync<{ id: string; folder_id: string | null }>('SELECT id, folder_id FROM notes'),
    db.getAllAsync<{ id: string; parent_id: string | null; name: string }>('SELECT id, parent_id, name FROM folders'),
    loadWins(db),
    db.getAllAsync<{ id: string; deck_id: string }>('SELECT id, deck_id FROM learning_paths WHERE deck_id IS NOT NULL'),
  ]);

  const folderById = new Map(folders.map((f) => [f.id, f]));
  const topFolder = (id: string | null) => {
    let folder = id ? folderById.get(id) : undefined;
    // The limit only guards against folders that somehow contain each other.
    for (let i = 0; i < 50 && folder?.parent_id && folderById.has(folder.parent_id); i += 1) {
      folder = folderById.get(folder.parent_id);
    }
    return folder?.name ?? '';
  };

  return {
    activity: new Map(activity.map((entry) => [entry.day, entry])),
    reviews,
    time,
    goals,
    cards: cards.map((c) => ({
      id: c.id,
      deckId: c.deck_id,
      front: mendLatex(c.front),
      createdDay: dayKey(new Date(c.created_at)),
      deleted: c.deleted_at !== null,
    })),
    decks: decks.map((d) => ({
      id: d.id,
      name: d.name,
      deleted: d.deleted_at !== null,
      studySeconds: d.study_seconds ?? 0,
    })),
    noteFolders: new Map(notes.map((n) => [n.id, topFolder(n.folder_id)])),
    wins,
    pathDecks: new Map(pathDecks.map((p) => [p.id, p.deck_id])),
  };
}

async function loadWins(db: SQLiteDatabase): Promise<Win[]> {
  const [quizzes, exercises, nodes, sessions, paths, missed, skips] = await Promise.all([
    db.getAllAsync<{ id: string; at: string; score: number; total: number; pathId: string | null }>(
      `SELECT a.quiz_id AS id, a.finished_at AS at, a.score, a.total,
              CASE WHEN json_valid(q.source) AND json_extract(q.source, '$.kind') = 'path_topic' THEN json_extract(q.source, '$.pathId') END AS pathId
        FROM quiz_attempts a LEFT JOIN quizzes q ON q.id = a.quiz_id WHERE a.total > 0`,
    ),
    db.getAllAsync<{ id: string; at: string; difficulty: string | null; pathId: string }>(
      `SELECT a.exercise_id AS id, a.created_at AS at, e.difficulty, a.path_id AS pathId FROM exercise_attempts a
        LEFT JOIN path_exercises e ON e.id = a.exercise_id WHERE a.passed = 1 AND a.solution_seen = 0`,
    ),
    db.getAllAsync<{ id: string; kind: string; at: string; pathId: string }>(
      `SELECT id, kind, completed_at AS at, path_id AS pathId FROM path_nodes
        WHERE state = 'completed' AND completed_at IS NOT NULL AND kind IN ('topic', 'project', 'milestone')`,
    ),
    db.getAllAsync<{ id: string; day: string; pathId: string }>("SELECT id, day, path_id AS pathId FROM path_sessions WHERE status = 'done'"),
    // Finished with most of its topics done: marking an empty path finished earns nothing. Its
    // topics deleted with it still count, so deleting the path keeps the XP. On the day it was
    // marked finished, so later changes to the path don't move it (finished before db.ts v29: the
    // day its last topic was finished).
    db.getAllAsync<{ id: string; at: string }>(
      `SELECT p.id, COALESCE(p.completed_at, (
           SELECT MAX(n.completed_at) FROM path_nodes n
            WHERE n.path_id = p.id AND (n.deleted_at IS NULL OR n.deleted_at = p.deleted_at)
              AND n.state = 'completed' AND n.kind IN ('topic', 'project', 'milestone')
         ), p.updated_at) AS at
        FROM learning_paths p
        WHERE p.status = 'completed' AND (
          SELECT CASE WHEN COUNT(*) = 0 THEN 0 ELSE 1.0 * SUM(n.state = 'completed') / COUNT(*) END
            FROM path_nodes n WHERE n.path_id = p.id AND (n.deleted_at IS NULL OR n.deleted_at = p.deleted_at)
              AND n.state != 'skipped' AND n.kind IN ('topic', 'project', 'milestone')
        ) >= ?`,
      XP.pathDoneShare,
    ),
    // Missed, or still planned for a day gone by while the path is active; not when a session made
    // up for it was done. Never on a deleted path: deleting it deletes its sessions, but a sync can
    // bring some back (planned on another device before it heard of the delete).
    db.getAllAsync<{ id: string; day: string; pathId: string }>(
      `SELECT s.id, s.day, s.path_id AS pathId FROM path_sessions s
         JOIN learning_paths p ON p.id = s.path_id AND p.deleted_at IS NULL
        WHERE s.deleted_at IS NULL AND (s.status = 'missed' OR (s.status = 'planned' AND s.day < ? AND p.status = 'active'))
          AND NOT EXISTS (SELECT 1 FROM path_sessions r WHERE r.replaces_id = s.id AND r.status = 'done')`,
      dayKey(new Date()),
    ),
    // Steps skipped, while the path and the topic are there.
    db.getAllAsync<{ id: string; details: string; noteId: string | null; pathId: string }>(
      `SELECT n.id, n.details, n.note_id AS noteId, n.path_id AS pathId FROM path_nodes n
         JOIN learning_paths p ON p.id = n.path_id AND p.deleted_at IS NULL
        WHERE n.deleted_at IS NULL AND n.details LIKE '%"skipped"%'`,
    ),
  ]);
  const day = (iso: string) => dayKey(new Date(iso));
  const wins: Win[] = [
    ...quizzes.map((q): Win => ({ kind: 'quiz', id: q.id, day: day(q.at), percent: Math.round((Math.min(q.score, q.total) / q.total) * 100), pathId: q.pathId })),
    ...exercises.map((e): Win => ({ kind: 'exercise', id: e.id, day: day(e.at), difficulty: e.difficulty ?? 'medium', pathId: e.pathId })),
    ...nodes.map((n): Win => ({ kind: n.kind === 'project' ? 'project' : 'topic', id: n.id, day: day(n.at), pathId: n.pathId })),
    ...sessions.map((s): Win => ({ kind: 'session', id: s.id, day: s.day, pathId: s.pathId })),
    ...paths.map((p): Win => ({ kind: 'path', id: p.id, day: day(p.at), pathId: p.id })),
    ...missed.map((m): Win => ({ kind: 'missed', id: m.id, day: m.day, pathId: m.pathId })),
    ...skips.flatMap((n): Win[] => {
      const details = tidyDetails(parseJson(n.details, {}));
      return SKIP_STEPS.filter((step) => isSkipped({ details, noteId: n.noteId }, step)).map((step) => ({
        kind: 'skipped' as const,
        id: `${n.id}:${step}`,
        day: day(details.skipped![step]!),
        pathId: n.pathId,
        step,
      }));
    }),
  ];
  return wins.sort((a, b) => a.day.localeCompare(b.day));
}
