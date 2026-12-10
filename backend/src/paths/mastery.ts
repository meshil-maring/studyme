// PORTED from the app: mobile/src/lib/path-mastery.ts, the same rules. Changes: the imports, and
// `dayOf` so days follow the student's time zone (the default is the app's behaviour).
// test/path-parity.test.ts runs both on the same inputs, so change them together.
//
// How well a student knows each topic of a learning path, from what they actually did: quiz
// attempts, exercises solved on their own, revision results and the topic's flashcards. Opening or
// reading a lesson is never evidence. "Completed" (the work was done, lib/paths.ts completion) and
// "mastered" (the results show it) are different things and are shown apart.
import { addDays, dayKey, fromDayKey } from './dates.ts';
import type { ExerciseAttempt, MasteryCriteria, PathExercise, PathNode, PathSession } from './model.ts';

// The app's quiz and review shapes (mobile/src/lib/quiz.ts, data/types.ts), as far as mastery reads them.
export type Rating = 'hard' | 'ok' | 'easy';
export type QuizQuestion = { id: string; question: string };
export type QuizAttempt = {
  id: string;
  quizId: string;
  mode: 'all' | 'wrong';
  responses: { questionId: string; mark: 'correct' | 'partial' | 'wrong' }[];
  score: number;
  total: number;
  startedAt: string;
  finishedAt: string;
};
export const percentOf = (attempt: Pick<QuizAttempt, 'score' | 'total'>) =>
  attempt.total === 0 ? 0 : Math.round((attempt.score / attempt.total) * 100);

/** The student's day of an ISO time. The app uses the phone's time zone; the server passes the student's. */
export type DayOf = (iso: string) => string;
const localDayOf: DayOf = (iso) => dayKey(new Date(iso));

/** not_started: nothing done yet. learning: under way. struggling: results show difficulty.
 * passed: quiz and exercises meet the criteria. mastered: passed, and still known at the revision check. */
export type MasteryLevel = 'not_started' | 'learning' | 'struggling' | 'passed' | 'mastered';

export type Signal =
  | 'low_quiz' // latest full quiz under LOW_QUIZ
  | 'no_improvement' // two or more full quizzes, latest under the target and no better than the first
  | 'repeated_mistakes' // the same question wrong in two or more attempts
  | 'stuck_exercise' // a required exercise failed STUCK_ATTEMPTS times and not solved
  | 'needed_solution' // an exercise's solution was looked at before it was solved
  | 'hard_cards' // most of the topic's card reviews rated Hard
  | 'slow' // much longer than planned, and not passed yet
  | 'strong_quiz' // first full quiz at STRONG_QUIZ or more
  | 'first_try'; // every required exercise solved at the first attempt, with no hints

export const STRUGGLING_SIGNALS: readonly Signal[] = ['low_quiz', 'no_improvement', 'repeated_mistakes', 'stuck_exercise', 'needed_solution', 'hard_cards', 'slow'];
export const STRONG_SIGNALS: readonly Signal[] = ['strong_quiz', 'first_try'];

export const LOW_QUIZ = 60;
export const STRONG_QUIZ = 90;
export const STUCK_ATTEMPTS = 3;
/** Card reviews needed before the topic's cards say anything. */
export const MIN_CARD_REVIEWS = 5;
/** Kinds of exercise that must be solved for "passed" (multiple choice and projects are extra). */
const REQUIRED_KINDS = new Set(['coding', 'problem', 'assignment']);

export type TopicEvidence = {
  node: PathNode;
  /** The topic's quizzes (source kind 'path_topic') and every attempt at them. */
  quizzes: { id: string; questions: Pick<QuizQuestion, 'id' | 'question'>[] }[];
  quizAttempts: QuizAttempt[];
  exercises: PathExercise[];
  attempts: ExerciseAttempt[];
  sessions: PathSession[];
  /** Reviews of the flashcards made from the topic's lesson. */
  reviews: { day: string; rating: Rating }[];
  /** Seconds studied on the topic outside its sessions (lesson, quiz, exercises). */
  outsideSeconds?: number;
};

export type TopicMastery = {
  nodeId: string;
  level: MasteryLevel;
  quiz: { attempts: number; first: number | null; latest: number | null; best: number | null; passedAt: string | null };
  exercises: { required: number; solved: number; withSolution: number; attempted: number; failedAttempts: number; solvedAt: string | null };
  revision: { needed: boolean; dueDay: string | null; done: boolean; by: 'quiz' | 'cards' | null };
  cards: { reviews: number; accuracy: number | null; hard: number };
  minutes: number;
  signals: Signal[];
  /** Quiz questions answered wrong more than once, most often first. */
  mistakes: { question: string; times: number }[];
  /** Exercises failed STUCK_ATTEMPTS times or more and not solved. */
  stuck: string[];
  /** What is still needed for the next level, in words (empty when mastered). */
  missing: string[];
};

const isFull = (a: QuizAttempt) => a.mode === 'all';
const byTime = <T extends { createdAt?: string; finishedAt?: string }>(a: T, b: T) =>
  (a.finishedAt ?? a.createdAt ?? '').localeCompare(b.finishedAt ?? b.createdAt ?? '');
const remembered = (r: Rating) => r === 'ok' || r === 'easy';
const later = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a > b ? a : b);

/** An exercise solved on the student's own: a passing attempt made without having seen the solution. */
function solvedAt(attempts: ExerciseAttempt[]): string | null {
  return attempts.filter((a) => a.passed && !a.solutionSeen).sort(byTime)[0]?.createdAt ?? null;
}

export function topicMastery(e: TopicEvidence, now: Date = new Date(), dayOf: DayOf = localDayOf): TopicMastery {
  const c: MasteryCriteria = e.node.criteria;
  const isProject = e.node.kind === 'project';

  // Quizzes: full attempts only (a retry of the questions missed isn't a fair score).
  const full = e.quizAttempts.filter(isFull).sort(byTime);
  const percents = full.map(percentOf);
  const passing = full.find((a) => percentOf(a) >= c.quizPercent) ?? null;
  const quiz = {
    attempts: full.length,
    first: percents[0] ?? null,
    latest: percents.at(-1) ?? null,
    best: percents.length ? Math.max(...percents) : null,
    passedAt: passing?.finishedAt ?? null,
  };

  // Exercises. Coding ones the app couldn't check by running (verified false) aren't required:
  // they can't be marked objectively.
  const attemptsOf = (id: string) => e.attempts.filter((a) => a.exerciseId === id);
  const counted = e.exercises.filter((x) => !(x.kind === 'coding' && x.spec.verified === false));
  const required = isProject
    ? counted.filter((x) => x.kind === 'project' || x.kind === 'mini_project')
    : counted.filter((x) => REQUIRED_KINDS.has(x.kind));
  const solvedTimes = required.map((x) => solvedAt(attemptsOf(x.id)));
  const anySolved = counted.map((x) => solvedAt(attemptsOf(x.id))).filter((t): t is string => t !== null).sort()[0] ?? null;
  const exercisesOk = !c.exercisesPassed || (required.length > 0 ? solvedTimes.every((t) => t !== null) : anySolved !== null);
  const exercises = {
    required: required.length,
    solved: solvedTimes.filter(Boolean).length,
    // Passed only after seeing the solution: done, but not on their own (yet).
    withSolution: required.filter((x, i) => solvedTimes[i] === null && attemptsOf(x.id).some((a) => a.passed)).length,
    attempted: new Set(e.attempts.map((a) => a.exerciseId)).size,
    failedAttempts: e.attempts.filter((a) => !a.passed).length,
    solvedAt: exercisesOk ? (required.length > 0 ? solvedTimes.reduce<string | null>((m, t) => later(m, t), null) : anySolved) : null,
  };

  // Cards made from the lesson.
  const hard = e.reviews.filter((r) => r.rating === 'hard').length;
  const cards = {
    reviews: e.reviews.length,
    accuracy: e.reviews.length ? Math.round((e.reviews.filter((r) => remembered(r.rating)).length / e.reviews.length) * 100) : null,
    hard,
  };

  // Passed: projects by their project work; topics by quiz and exercises.
  const quizOk = isProject || quiz.passedAt !== null;
  const passed = quizOk && exercisesOk;
  // When the last criterion was met (the revision check counts from then).
  const passedAt = passed ? later(isProject ? null : quiz.passedAt, exercises.solvedAt) : null;

  // Revision check: still known some days after passing, by a full quiz or the topic's cards.
  const needed = !isProject && c.revisionAfterDays > 0;
  const dueDay = passed && needed && passedAt ? dayKey(addDays(fromDayKey(dayOf(passedAt)), c.revisionAfterDays)) : null;
  let by: 'quiz' | 'cards' | null = null;
  if (dueDay) {
    const afterDue = (iso: string) => dayOf(iso) >= dueDay;
    if (full.some((a) => afterDue(a.finishedAt) && percentOf(a) >= c.revisionPercent)) by = 'quiz';
    else {
      const late = e.reviews.filter((r) => r.day >= dueDay);
      if (late.length >= MIN_CARD_REVIEWS && (late.filter((r) => remembered(r.rating)).length / late.length) * 100 >= c.revisionPercent) by = 'cards';
    }
  }
  const revision = { needed, dueDay, done: by !== null, by };

  // Signals.
  const minutes = Math.round((e.sessions.filter((s) => s.status === 'done').reduce((sum, s) => sum + s.seconds, 0) + (e.outsideSeconds ?? 0)) / 60);
  const wrongCount = new Map<string, number>();
  for (const a of e.quizAttempts) for (const r of a.responses) if (r.mark === 'wrong') wrongCount.set(`${a.quizId}/${r.questionId}`, (wrongCount.get(`${a.quizId}/${r.questionId}`) ?? 0) + 1);
  const questionText = new Map<string, string>(e.quizzes.flatMap((q) => q.questions.map((x) => [`${q.id}/${x.id}`, x.question] as const)));
  const mistakes = [...wrongCount.entries()]
    .filter(([, n]) => n >= 2)
    .map(([key, times]) => ({ question: questionText.get(key) ?? 'A quiz question', times }))
    .sort((a, b) => b.times - a.times)
    .slice(0, 5);
  const stuck = required.filter((x, i) => solvedTimes[i] === null && attemptsOf(x.id).filter((a) => !a.passed).length >= STUCK_ATTEMPTS).map((x) => x.title);
  const neededSolution = counted.some((x) => {
    const list = attemptsOf(x.id);
    const seen = list.filter((a) => a.solutionSeen).sort(byTime)[0];
    const solved = solvedAt(list);
    return seen && (!solved || solved > seen.createdAt);
  });
  const firstTry =
    required.length > 0 &&
    required.every((x) => {
      const first = attemptsOf(x.id).sort(byTime)[0];
      return first?.passed && first.hintsUsed === 0 && !first.solutionSeen;
    });

  const signals: Signal[] = [];
  if (quiz.latest !== null && quiz.latest < LOW_QUIZ) signals.push('low_quiz');
  if (full.length >= 2 && quiz.latest! < c.quizPercent && quiz.latest! <= quiz.first!) signals.push('no_improvement');
  if (mistakes.length > 0) signals.push('repeated_mistakes');
  if (stuck.length > 0) signals.push('stuck_exercise');
  if (neededSolution) signals.push('needed_solution');
  if (cards.reviews >= MIN_CARD_REVIEWS && hard / cards.reviews >= 0.5) signals.push('hard_cards');
  if (!passed && e.node.estMinutes >= 10 && minutes > e.node.estMinutes * 1.5) signals.push('slow');
  if (quiz.first !== null && quiz.first >= STRONG_QUIZ) signals.push('strong_quiz');
  if (firstTry) signals.push('first_try');

  const started =
    e.quizAttempts.length > 0 || e.attempts.length > 0 || e.sessions.some((s) => s.status === 'done') || e.node.state !== 'not_started' || cards.reviews > 0;
  const mastered = passed && (!needed || revision.done);
  const struggling = !mastered && signals.some((s) => STRUGGLING_SIGNALS.includes(s));
  const level: MasteryLevel = mastered ? 'mastered' : passed ? 'passed' : struggling ? 'struggling' : started ? 'learning' : 'not_started';

  // What is still needed, in words.
  const missing: string[] = [];
  if (!mastered) {
    if (!quizOk) {
      missing.push(quiz.best === null ? `Score ${c.quizPercent}% or more on the topic quiz` : `Score ${c.quizPercent}% or more on the topic quiz (best so far ${quiz.best}%)`);
    }
    if (!exercisesOk) {
      missing.push(
        required.length > 0
          ? `Solve the ${required.length === 1 ? 'exercise' : `${required.length} exercises`} on your own (${exercises.solved} of ${required.length} done)`
          : 'Solve an exercise on your own',
      );
    }
    if (passed && needed && !revision.done && dueDay) {
      missing.push(
        dueDay > dayOf(now.toISOString())
          ? `Revise it from ${dueDay}: a quiz or the topic's cards at ${c.revisionPercent}% or more`
          : `Revise it now: a quiz or the topic's cards at ${c.revisionPercent}% or more`,
      );
    }
  }

  return { nodeId: e.node.id, level, quiz, exercises, revision, cards, minutes, signals, mistakes, stuck, missing };
}

export type PathMastery = {
  topics: Map<string, TopicMastery>;
  /** Topics and projects by level (skipped ones left out). */
  counts: Record<MasteryLevel, number>;
  /** Mastered share of the topics not skipped, percent. Not the same as completion. */
  masteredPercent: number;
};

/** Mastery for every topic and project of a path. */
export function pathMastery(evidence: TopicEvidence[], now: Date = new Date(), dayOf: DayOf = localDayOf): PathMastery {
  const topics = new Map<string, TopicMastery>();
  const counts: Record<MasteryLevel, number> = { not_started: 0, learning: 0, struggling: 0, passed: 0, mastered: 0 };
  let counted = 0;
  for (const e of evidence) {
    const m = topicMastery(e, now, dayOf);
    topics.set(e.node.id, m);
    if (e.node.state === 'skipped') continue;
    counts[m.level]++;
    counted++;
  }
  return { topics, counts, masteredPercent: counted ? Math.round((counts.mastered / counted) * 100) : 0 };
}

/** The day a revision check becomes due, as a Date (for the calendar). */
export const revisionDate = (m: TopicMastery): Date | null => (m.revision.dueDay ? fromDayKey(m.revision.dueDay) : null);
