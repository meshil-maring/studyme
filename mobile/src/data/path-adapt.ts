import type { SQLiteDatabase } from 'expo-sqlite';

import { addDays, dayKey } from '@/lib/dates';
import { LOCAL_ACTIONS, recommendations, type Recommendation } from '@/lib/path-adapt';
import { pathMastery, type PathMastery, type TopicEvidence } from '@/lib/path-mastery';
import { schedule, topicParts } from '@/lib/path-schedule';
import { studyItems, type PathNode, type PathSession } from '@/lib/paths';
import type { Rating } from './types';

import { dayLoad, planCalendar, type CalendarResult } from './path-calendar';
import {
  addSessions,
  decide,
  getNode,
  getPath,
  listActiveSessions,
  listDecisions,
  listExerciseAttempts,
  listExercises,
  listNodes,
  listSessions,
  markSession,
  setNodeState,
} from './paths';
import { loadQuizData } from './quizzes';
import { pathTimeOutsideSessions } from './study-time';

// A learning path's progress and what to change, from the student's own data on this device:
// mastery per topic (lib/path-mastery.ts) and recommendations (lib/path-adapt.ts). Recommendations
// that need no AI are carried out here once the student accepts them; the others are carried out
// by the screen (it asks the AI), which then calls completeRecommendation.

/** Everything recorded about each topic and project of a path. */
export async function loadPathEvidence(
  db: SQLiteDatabase,
  pathId: string,
): Promise<{ nodes: PathNode[]; sessions: PathSession[]; evidence: TopicEvidence[] }> {
  const [nodes, sessions, exercises, attempts, quizData, outside] = await Promise.all([
    listNodes(db, pathId),
    listSessions(db, pathId),
    listExercises(db, { pathId }),
    listExerciseAttempts(db, { pathId }),
    loadQuizData(db),
    pathTimeOutsideSessions(db, pathId),
  ]);
  const items = studyItems(nodes);
  const quizzes = quizData.quizzes.filter((q) => q.source?.kind === 'path_topic' && q.source.pathId === pathId);

  // Reviews of the cards made from each topic's lesson.
  const noteIds = items.map((n) => n.noteId).filter((id): id is string => Boolean(id));
  const reviews = noteIds.length
    ? await db.getAllAsync<{ note_id: string; day: string; rating: Rating }>(
        `SELECT c.note_id, e.day, e.rating FROM study_events e JOIN cards c ON c.id = e.card_id
          WHERE e.type = 'review' AND e.rating IS NOT NULL AND c.note_id IN (${noteIds.map(() => '?').join(', ')})`,
        ...noteIds,
      )
    : [];

  const evidence = items.map((node): TopicEvidence => {
    const mine = quizzes.filter((q) => q.source?.kind === 'path_topic' && q.source.nodeId === node.id);
    const ids = new Set(mine.map((q) => q.id));
    return {
      node,
      quizzes: mine.map((q) => ({ id: q.id, questions: q.questions })),
      quizAttempts: quizData.attempts.filter((a) => ids.has(a.quizId)),
      exercises: exercises.filter((x) => x.nodeId === node.id),
      attempts: attempts.filter((a) => a.nodeId === node.id),
      sessions: sessions.filter((s) => s.nodeId === node.id),
      outsideSeconds: outside.filter((o) => o.nodeId === node.id).reduce((sum, o) => sum + o.seconds, 0),
      reviews: node.noteId ? reviews.filter((r) => r.note_id === node.noteId).map((r) => ({ day: r.day, rating: r.rating })) : [],
    };
  });
  return { nodes, sessions, evidence };
}

export type PathProgress = { mastery: PathMastery; recommendations: Recommendation[] };

/** Mastery for every topic, and what to change (leaving out what the student already answered). */
export async function pathProgress(db: SQLiteDatabase, pathId: string, now: Date = new Date()): Promise<PathProgress> {
  const { nodes, sessions, evidence } = await loadPathEvidence(db, pathId);
  const mastery = pathMastery(evidence, now);
  const hardExercises = new Map<string, number>();
  for (const e of evidence) hardExercises.set(e.node.id, e.exercises.filter((x) => x.difficulty === 'hard').length);
  const recs = recommendations({
    items: studyItems(nodes),
    mastery: mastery.topics,
    sessions,
    decisions: await listDecisions(db, pathId),
    hardExercises,
    today: dayKey(now),
  });
  return { mastery, recommendations: recs };
}

export type ApplyResult =
  | { done: true; calendar?: CalendarResult }
  /** Needs the AI: the screen asks it (lib/path-practice.ts builds the request), then calls completeRecommendation. */
  | { done: false; needsAi: Recommendation['type'] };

/**
 * Carries out a recommendation the student accepted. Completed work is never undone: sessions
 * that go are marked skipped (kept as history), and topics only ever move forward.
 */
export async function applyRecommendation(db: SQLiteDatabase, pathId: string, rec: Recommendation, now: Date = new Date()): Promise<ApplyResult> {
  if (!LOCAL_ACTIONS.includes(rec.type)) return { done: false, needsAi: rec.type };
  const path = await getPath(db, pathId);
  if (!path) throw new Error('That learning path no longer exists.');
  const sessions = await listSessions(db, pathId);
  const plannedFor = (nodeId: string | null) => sessions.filter((s) => s.nodeId === nodeId && s.status === 'planned');
  let calendar: CalendarResult | undefined;

  switch (rec.type) {
    case 'schedule_revision': {
      const node = rec.nodeId ? await getNode(db, rec.nodeId) : null;
      if (!node) break;
      const block = topicParts(node, path.availability, path.preferences.practiceShare).revisions[0]?.block ?? { nodeId: node.id, kind: 'revision' as const, minutes: 15 };
      const today = dayKey(now);
      const busy = (await listActiveSessions(db, today, dayKey(addDays(now, 60)))).filter((s) => s.status === 'planned' || s.status === 'done');
      const own = sessions.filter((s) => s.day >= today);
      const result = schedule({
        availability: path.availability,
        startDay: today,
        notBefore: now.getHours() * 60 + now.getMinutes(),
        main: [],
        revisions: [{ block, dueDay: today }],
        busy: [...busy, ...own.filter((s) => s.status === 'planned' || s.status === 'done')],
        load: dayLoad(own),
      });
      await addSessions(db, pathId, result.sessions);
      break;
    }
    case 'skip_ahead': {
      if (!rec.nodeId) break;
      for (const s of plannedFor(rec.nodeId).filter((x) => x.kind !== 'revision')) await markSession(db, s.id, 'skipped');
      await setNodeState(db, rec.nodeId, 'completed');
      calendar = await planCalendar(db, pathId, now);
      break;
    }
    case 'trim_revision': {
      if (!rec.nodeId) break;
      const [, ...extra] = plannedFor(rec.nodeId).filter((s) => s.kind === 'revision').sort((a, b) => a.day.localeCompare(b.day));
      for (const s of extra) await markSession(db, s.id, 'skipped');
      break;
    }
    case 'catch_up':
      calendar = await planCalendar(db, pathId, now);
      break;
  }
  await decide(db, pathId, rec.key, 'accepted');
  return { done: true, calendar };
}

/** After the screen carried out an AI recommendation (e.g. made the extra exercises). */
export async function completeRecommendation(db: SQLiteDatabase, pathId: string, key: string): Promise<void> {
  await decide(db, pathId, key, 'accepted');
}

/** The student said no: it isn't shown again until there are new results. */
export async function dismissRecommendation(db: SQLiteDatabase, pathId: string, key: string): Promise<void> {
  await decide(db, pathId, key, 'dismissed');
}
