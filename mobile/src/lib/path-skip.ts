// Skipping one step of a learning-path topic (Learn it, Practise, Pass the quiz): for what the
// student already knows. It costs a little XP (lib/achievements.ts XP.skippedStep), which comes back
// when the skip is undone or the step is done after all, and its sessions leave the calendar. The
// student chooses when they make the path whether steps can be skipped (Preferences.allowSkip).
// A skipped step is never counted as known: mastery is still only measured (lib/path-mastery.ts).
import { topicParts, type KnownSession } from './path-schedule';
import type { Availability, PathNode, SessionKind, SkipStep } from './paths';

/** A topic's steps; "revise" can't be skipped by itself. */
export type StepKey = SkipStep | 'revise';

/** The study sessions each step is for. */
export const STEP_SESSIONS: Record<StepKey, readonly SessionKind[]> = {
  learn: ['learn'],
  practise: ['practice', 'project'],
  quiz: ['quiz'],
  revise: ['revision'],
};

type Skippable = Pick<PathNode, 'details' | 'noteId'>;

/** Whether a step is skipped. A lesson made since, here or by a connected AI app, undoes skipping Learn it. */
export function isSkipped(node: Skippable, step: SkipStep): boolean {
  return Boolean(node.details.skipped?.[step]) && !(step === 'learn' && node.noteId);
}

/** The revision check opens once the topic is passed, so without its practice or its quiz it never comes. */
export const revisionSkipped = (node: Skippable) => isSkipped(node, 'practise') || isSkipped(node, 'quiz');

/** The steps skipped, with the revision that goes with them. */
export function skippedSteps(node: Skippable): StepKey[] {
  const steps: StepKey[] = (['learn', 'practise', 'quiz'] as const).filter((s) => isSkipped(node, s));
  return revisionSkipped(node) ? [...steps, 'revise'] : steps;
}

/**
 * The sessions skipped steps would have had, as skipped ones, so the calendar doesn't plan them
 * (lib/path-schedule.ts remainingWork never plans a skipped session again).
 */
export function skippedSessions(nodes: PathNode[], availability: Availability, practiceShare: number): KnownSession[] {
  return nodes.flatMap((node) => {
    const kinds = skippedSteps(node).flatMap((step) => STEP_SESSIONS[step]);
    if (kinds.length === 0) return [];
    const parts = topicParts(node, availability, practiceShare);
    return [...parts.main, ...parts.revisions.map((r) => r.block)]
      .filter((block) => kinds.includes(block.kind))
      .map((block, i): KnownSession => ({
        id: `skip:${node.id}:${i}`,
        nodeId: node.id,
        kind: block.kind,
        status: 'skipped',
        edited: false,
        day: '0000-00-00',
        startMinute: 0,
        minutes: block.minutes,
      }));
  });
}
