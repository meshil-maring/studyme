import type { Availability, PathNode, SessionKind, SkipStep } from './model.ts';
import { topicParts, type KnownSession } from './schedule.ts';

// Steps of a topic the student skipped in the app, so a calendar planned here doesn't bring their
// sessions back. A port of mobile/src/lib/path-skip.ts (test/path-parity.test.ts compares them).

const STEP_SESSIONS: Record<SkipStep | 'revise', readonly SessionKind[]> = {
  learn: ['learn'],
  practise: ['practice', 'project'],
  quiz: ['quiz'],
  revise: ['revision'],
};

type Skippable = Pick<PathNode, 'details' | 'noteId'>;

/** Whether a step is skipped. A lesson made since undoes skipping Learn it. */
const isSkipped = (node: Skippable, step: SkipStep) => Boolean(node.details.skipped?.[step]) && !(step === 'learn' && node.noteId);

/** The steps skipped, with the revision that goes with the practice and the quiz. */
export function skippedSteps(node: Skippable): (SkipStep | 'revise')[] {
  const steps: (SkipStep | 'revise')[] = (['learn', 'practise', 'quiz'] as const).filter((s) => isSkipped(node, s));
  return isSkipped(node, 'practise') || isSkipped(node, 'quiz') ? [...steps, 'revise'] : steps;
}

/** The sessions skipped steps would have had, as skipped ones: remainingWork never plans those again. */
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
