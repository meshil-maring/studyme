// What the AI is told about a student's learning path, all measured on the device:
// - journeyContext: a short text for the study assistant (chat `journey`), so it answers in the
//   context of where the student is.
// - pathSnapshot: the numbers behind the progress explanation (path_insights), which may only talk
//   about these numbers.
import type { PathMastery } from './path-mastery';
import { clock, currentStage, dayLabel, SESSION_KINDS, type PathStats } from './path-view';
import { buildTree, studyItems, type LearningPath, type PathNode, type PathSession } from './paths';

/** Longest journey text sent (the server allows 6,000). */
export const JOURNEY_CHARS = 5500;

const LEVEL_WORDS = { not_started: 'not started', learning: 'learning', struggling: 'needs work', passed: 'passed', mastered: 'mastered' } as const;

export function journeyContext(input: {
  path: LearningPath;
  nodes: PathNode[];
  mastery: PathMastery;
  sessions: PathSession[];
  today: string;
  /** The topic the student is asking from, if any. */
  focusNodeId?: string | null;
}): string {
  const { path, nodes, mastery, sessions, today } = input;
  const items = studyItems(nodes);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const focus = (input.focusNodeId && byId.get(input.focusNodeId)) || items.find((n) => n.state !== 'completed' && n.state !== 'skipped') || null;
  const stage = currentStage(buildTree(nodes));
  const lines: string[] = [];

  lines.push(`Learning path: ${path.title}. Goal: ${path.goal || path.title}.`);
  lines.push(`Started as ${path.level}; aiming for ${path.target}.${path.preferences.codeLanguage ? ` Programming language: ${path.preferences.codeLanguage}.` : ''}`);
  if (stage) lines.push(`Current stage: ${stage.title}.`);
  if (focus) {
    const m = mastery.topics.get(focus.id);
    lines.push(`${input.focusNodeId ? 'Asking about the topic' : 'Current topic'}: ${focus.title}${m ? ` (${LEVEL_WORDS[m.level]})` : ''}.`);
    if (focus.objectives.length) lines.push(`Its objectives: ${focus.objectives.join('; ')}.`);
  }

  const done = items.filter((n) => n.state === 'completed').map((n) => n.title);
  if (done.length) lines.push(`Lessons completed: ${done.slice(-15).join(', ')}${done.length > 15 ? ` (and ${done.length - 15} earlier)` : ''}.`);

  const weak = items
    .map((n) => ({ n, m: mastery.topics.get(n.id) }))
    .filter(({ m }) => m?.level === 'struggling')
    .map(({ n, m }) => {
      const parts = [m!.quiz.best !== null ? `best quiz ${m!.quiz.best}% (target ${n.criteria.quizPercent}%)` : null, m!.mistakes[0] ? `keeps getting wrong: "${m!.mistakes[0].question}"` : null, m!.stuck[0] ? `stuck on exercise "${m!.stuck[0]}"` : null]
        .filter(Boolean)
        .join('; ');
      return `${n.title}${parts ? ` (${parts})` : ''}`;
    });
  if (weak.length) lines.push(`Topics that need work: ${weak.slice(0, 6).join(' | ')}.`);

  const mastered = items.filter((n) => mastery.topics.get(n.id)?.level === 'mastered').map((n) => n.title);
  if (mastered.length) lines.push(`Mastered: ${mastered.slice(-10).join(', ')}.`);

  const quizzes = items
    .map((n) => ({ n, m: mastery.topics.get(n.id) }))
    .filter(({ m }) => m && m.quiz.latest !== null)
    .slice(-6)
    .map(({ n, m }) => `${n.title} latest ${m!.quiz.latest}%, best ${m!.quiz.best}%`);
  if (quizzes.length) lines.push(`Recent quiz results: ${quizzes.join('; ')}.`);

  // Work left on the calendar for a finished or skipped topic isn't coming any more; its revision is.
  const settled = (s: PathSession) => {
    const state = s.nodeId ? byId.get(s.nodeId)?.state : undefined;
    return (state === 'completed' || state === 'skipped') && s.kind !== 'revision';
  };
  const upcoming = sessions
    .filter((s) => s.status === 'planned' && s.day >= today && !settled(s))
    .slice(0, 4)
    .map((s) => `${dayLabel(s.day, today)} ${clock(s.startMinute)}–${clock(s.startMinute + s.minutes)} ${SESSION_KINDS[s.kind].label}${s.nodeId && byId.get(s.nodeId) ? ` ${byId.get(s.nodeId)!.title}` : ''}`);
  if (upcoming.length) lines.push(`Coming sessions: ${upcoming.join('; ')}.`);

  const next = focus ? items[items.findIndex((n) => n.id === focus.id) + 1] : undefined;
  if (next) lines.push(`Next topic after that: ${next.title}.`);

  const text = lines.join('\n');
  return text.length > JOURNEY_CHARS ? `${text.slice(0, JOURNEY_CHARS - 1)}…` : text;
}

/** The measured numbers the progress explanation (path_insights) may use. */
export function pathSnapshot(input: { path: LearningPath; nodes: PathNode[]; stats: PathStats; mastery: PathMastery }): Record<string, unknown> {
  const { path, nodes, stats, mastery } = input;
  return {
    path: { title: path.title, goal: path.goal, status: path.status, finishBy: path.endDate },
    completion: { done: stats.completion.done, total: stats.completion.total - stats.completion.skipped, percent: stats.completion.percent, skipped: stats.completion.skipped },
    mastery: { mastered: stats.mastery.mastered, passedAwaitingRevision: stats.mastery.passed, needWork: stats.mastery.struggling, percent: stats.mastery.percent },
    currentStage: stats.currentStage,
    modules: stats.modules,
    lastSevenDays: stats.week,
    today: stats.today,
    exercises: stats.exercises,
    quizzes: stats.quizzes,
    topics: studyItems(nodes)
      .filter((n) => n.state !== 'skipped')
      .slice(0, 40)
      .map((n) => {
        const m = mastery.topics.get(n.id);
        return {
          name: n.title,
          state: n.state,
          level: m?.level ?? 'not_started',
          bestQuiz: m?.quiz.best ?? null,
          exercisesSolved: m ? `${m.exercises.solved}/${m.exercises.required}` : null,
          minutesStudied: m?.minutes ?? 0,
          stillNeeded: m?.missing ?? [],
        };
      }),
  };
}
