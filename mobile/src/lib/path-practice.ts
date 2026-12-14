// Lessons and practice for a learning-path topic: what to ask the AI for (backend
// src/ai/path-actions.ts), checking AI-made coding exercises by running their own solution, and
// marking attempts. Nothing here decides mastery (lib/path-mastery.ts does, from the attempts).
import { gradeRun, runnableLanguage, type RunOutcome, type RunRequest } from './code-runner';
import type { AttemptResult, ExerciseKind, ExerciseSpec, LearningPath, PathExercise, PathNode } from './paths';
import type { Difficulty } from './quiz';

// --- what the AI is asked for -----------------------------------------------------------------

type PathBrief = { title: string; goal: string; level: LearningPath['level'] };
type TopicBrief = { title: string; description: string; objectives: string[]; material: string[] };

export type LessonDepth = 'standard' | 'simpler' | 'deeper';
export type LessonRequest = {
  path: PathBrief;
  topic: TopicBrief;
  prerequisites: string[];
  language?: string | null;
  depth: LessonDepth;
  style?: string;
  instructions?: string;
};

export type ExercisesRequest = {
  path: PathBrief;
  topic: TopicBrief;
  language?: string | null;
  kinds: ExerciseKind[];
  count: number;
  difficulty: Difficulty;
  lesson?: string;
  avoid: string[];
  focus?: string;
  instructions?: string;
};

export type GeneratedExercise = {
  kind: ExerciseKind;
  title: string;
  prompt: string;
  language: string | null;
  difficulty: Difficulty;
  spec: ExerciseSpec;
};

export type CodeReviewRequest = {
  exercise: { title: string; prompt: string; language: string };
  code: string;
  run: { ran: boolean; testsRun: number; testsPassed: number; failures: { label: string; expected: string; got: string }[]; error?: string };
  attempt: number;
};
export type CodeReview = { summary: string; issues: { line: number | null; problem: string; why: string }[]; improvements: string[] };
export type AnswerReview = { met: boolean[]; score: number; passed: boolean; feedback: string; improvements: string[] };

/** Most lesson text sent with an exercise request (the server allows 20,000). */
export const LESSON_CONTEXT_CHARS = 18_000;

const brief = (path: LearningPath): PathBrief => ({ title: path.title, goal: path.goal || path.title, level: path.level });
const topicOf = (node: PathNode): TopicBrief => ({
  title: node.title,
  description: node.description,
  objectives: node.objectives,
  material: node.details.material,
});

/** The lesson request for a topic: what it builds on is the topics before it that the student finished. */
export function lessonRequest(path: LearningPath, node: PathNode, nodes: PathNode[], depth: LessonDepth = 'standard'): LessonRequest {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const prerequisites = node.prereqIds.flatMap((id) => {
    const p = byId.get(id);
    return p && p.state === 'completed' ? [p.title] : [];
  });
  const request: LessonRequest = { path: brief(path), topic: topicOf(node), prerequisites, language: path.preferences.codeLanguage, depth };
  if (path.preferences.style) request.style = path.preferences.style;
  return request;
}

/** What a topic is about, as text: to make its quiz from when it has no lesson (the student skipped it). */
export function topicOutline(node: PathNode): string {
  return [
    `# ${node.title}`,
    node.description,
    node.objectives.length ? `What the student should be able to do:\n${node.objectives.map((o) => `- ${o}`).join('\n')}` : '',
    node.details.material.length ? `What it covers:\n${node.details.material.map((m) => `- ${m}`).join('\n')}` : '',
    node.details.activities.length ? `Practice in it:\n${node.details.activities.map((a) => `- ${a}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The kinds of practice that suit a topic: code for programming paths, written work otherwise. */
export function defaultKinds(path: LearningPath, node: PathNode): ExerciseKind[] {
  if (node.kind === 'project') return ['project'];
  return path.preferences.codeLanguage ? ['coding', 'mcq', 'mini_project'] : ['mcq', 'problem', 'assignment'];
}

export function exercisesRequest(
  path: LearningPath,
  node: PathNode,
  options: { existing: PathExercise[]; lesson?: string; focus?: string; kinds?: ExerciseKind[]; count?: number; difficulty?: Difficulty },
): ExercisesRequest {
  const request: ExercisesRequest = {
    path: brief(path),
    topic: topicOf(node),
    language: path.preferences.codeLanguage,
    kinds: options.kinds ?? defaultKinds(path, node),
    count: options.count ?? (node.kind === 'project' ? 1 : 4),
    difficulty: options.difficulty ?? node.difficulty,
    avoid: options.existing.map((e) => e.title).slice(0, 50),
  };
  if (options.lesson) request.lesson = options.lesson.slice(0, LESSON_CONTEXT_CHARS);
  if (options.focus) request.focus = options.focus.slice(0, 2000);
  return request;
}

// --- checking AI-made exercises ---------------------------------------------------------------

export type Runner = { run(request: RunRequest): Promise<RunOutcome> };

/**
 * Keeps the exercises that work. A coding exercise in a language the app can run is run with its
 * own solution against all its tests, and kept only if every test passes: an AI mistake in a test
 * would otherwise mark right answers wrong. In other languages it is kept, marked as not checked.
 */
export async function verifyExercises(exercises: GeneratedExercise[], runner: Runner): Promise<{ kept: GeneratedExercise[]; dropped: number }> {
  const kept: GeneratedExercise[] = [];
  for (const exercise of exercises) {
    if (exercise.kind !== 'coding') {
      kept.push(exercise);
      continue;
    }
    const language = runnableLanguage(exercise.language);
    const tests = exercise.spec.tests ?? [];
    if (!language) {
      kept.push({ ...exercise, spec: { ...exercise.spec, verified: false } });
      continue;
    }
    if (!exercise.spec.solution || tests.length === 0) continue;
    const outcome = await runner.run({ language, code: exercise.spec.solution, inputs: tests.map((t) => t.input) });
    if (gradeRun(tests, outcome).passed) kept.push({ ...exercise, spec: { ...exercise.spec, verified: true } });
  }
  return { kept, dropped: exercises.length - kept.length };
}

// --- marking attempts -------------------------------------------------------------------------

export type Marked = { result: AttemptResult; score: number; passed: boolean };

/** A multiple-choice answer. */
export function markChoice(exercise: PathExercise, choice: number): Marked {
  const right = exercise.spec.answer === choice;
  return {
    result: { feedback: exercise.spec.explanation ?? '' },
    score: right ? 1 : 0,
    passed: right,
  };
}

/** Code: run against every test (hidden ones too); `ran: false` when the language can't run here. */
export async function markCode(exercise: PathExercise, code: string, runner: Runner): Promise<Marked> {
  const language = runnableLanguage(exercise.language);
  const tests = exercise.spec.tests ?? [];
  if (!language) {
    return { result: { ran: false, error: `${exercise.language ?? 'This language'} can't be run in the app, so it is checked by AI review.` }, score: 0, passed: false };
  }
  return gradeRun(tests, await runner.run({ language, code, inputs: tests.map((t) => t.input) }));
}

/** What to send for AI feedback on code, from the run's results. */
export function codeReviewRequest(exercise: PathExercise, code: string, result: AttemptResult, attempt: number): CodeReviewRequest {
  const run: CodeReviewRequest['run'] = {
    ran: result.ran === true,
    testsRun: result.testsRun ?? 0,
    testsPassed: result.testsPassed ?? 0,
    failures: (result.failures ?? []).slice(0, 5),
  };
  if (result.error) run.error = result.error.slice(0, 2000);
  return { exercise: { title: exercise.title, prompt: exercise.prompt, language: exercise.language ?? 'code' }, code, run, attempt };
}

/** Feedback text to keep with an attempt. */
export function reviewText(review: CodeReview | AnswerReview): string {
  if ('summary' in review) {
    const issues = review.issues.map((i) => `- ${i.line ? `Line ${i.line}: ` : ''}${i.problem}${i.why ? ` ${i.why}` : ''}`);
    const better = review.improvements.map((i) => `- ${i}`);
    return [review.summary, issues.length ? `\nWhat to fix:\n${issues.join('\n')}` : '', better.length ? `\nTo improve:\n${better.join('\n')}` : '']
      .join('')
      .trim();
  }
  const better = review.improvements.map((i) => `- ${i}`);
  return [review.feedback, better.length ? `\nTo improve:\n${better.join('\n')}` : ''].join('').trim();
}

// --- hints and the solution -------------------------------------------------------------------

/**
 * The hints shown so far: they come one at a time, only when asked for. The solution is shown
 * only when the student asks for it, and an attempt made after seeing it doesn't count as solved
 * on their own (lib/path-mastery.ts).
 */
export function hintsShown(spec: ExerciseSpec, used: number): string[] {
  return (spec.hints ?? []).slice(0, Math.max(0, used));
}

export const hasMoreHints = (spec: ExerciseSpec, used: number) => used < (spec.hints?.length ?? 0);

/** What the student sees before answering: no answer, solution or hidden tests. */
export function studentView(exercise: PathExercise): PathExercise & { spec: Omit<ExerciseSpec, 'answer' | 'solution'> } {
  const { answer: _answer, solution: _solution, tests, ...spec } = exercise.spec;
  return { ...exercise, spec: { ...spec, ...(tests ? { tests: tests.filter((t) => t.visible) } : {}) } };
}
