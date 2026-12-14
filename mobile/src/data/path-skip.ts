import type { SQLiteDatabase } from 'expo-sqlite';

import { dayKey } from '@/lib/dates';
import type { TopicMastery } from '@/lib/path-mastery';
import { skippedSteps, STEP_SESSIONS } from '@/lib/path-skip';
import type { PathNode, SkippedSteps, SkipStep } from '@/lib/paths';

import { planCalendar } from './path-calendar';
import { getNode, listSessions, removePlannedSessions, updateNode } from './paths';

// Skipping a step of a topic, and undoing it (rules in lib/path-skip.ts). What is skipped is kept
// with the topic's details, so it syncs like the rest of the path and the XP follows from it.

/**
 * Skips a step. Its sessions still to come leave the calendar, also ones the student moved by hand
 * and the one under way (`sessionId`), so a skipped step never counts as a missed session too.
 */
export async function skipStep(db: SQLiteDatabase, nodeId: string, step: SkipStep, options: { sessionId?: string; now?: Date } = {}): Promise<void> {
  const node = await getNode(db, nodeId);
  if (!node) return;
  const now = options.now ?? new Date();
  const details = { ...node.details, skipped: { ...node.details.skipped, [step]: now.toISOString() } };
  await updateNode(db, nodeId, { details });

  const kinds = skippedSteps({ ...node, details }).flatMap((s) => STEP_SESSIONS[s]);
  const today = dayKey(now);
  const minute = now.getHours() * 60 + now.getMinutes();
  const toCome = (await listSessions(db, node.pathId)).filter(
    (s) =>
      s.nodeId === nodeId &&
      s.status === 'planned' &&
      kinds.includes(s.kind) &&
      (s.id === options.sessionId || s.day > today || (s.day === today && s.startMinute + s.minutes > minute)),
  );
  await removePlannedSessions(db, toCome.map((s) => s.id));
  await planCalendar(db, node.pathId, now);
}

/** Puts skipped steps back: their XP comes back, and their sessions are planned again. */
export async function unskipSteps(db: SQLiteDatabase, nodeId: string, steps: readonly SkipStep[], now: Date = new Date()): Promise<void> {
  const node = await getNode(db, nodeId);
  if (!node?.details.skipped) return;
  const skipped: SkippedSteps = { ...node.details.skipped };
  for (const step of steps) delete skipped[step];
  await updateNode(db, nodeId, { details: { skipped } });
  await planCalendar(db, node.pathId, now);
}

/** Steps marked skipped that the student has done since: they aren't skipped any more. */
export function doneSinceSkipped(node: PathNode, mastery: TopicMastery | undefined): SkipStep[] {
  const skipped = node.details.skipped ?? {};
  const done: Record<SkipStep, boolean> = {
    learn: node.noteId !== null,
    practise: Boolean(mastery?.exercises.solvedAt),
    quiz: Boolean(mastery?.quiz.passedAt),
  };
  return (Object.keys(done) as SkipStep[]).filter((step) => skipped[step] && done[step]);
}
