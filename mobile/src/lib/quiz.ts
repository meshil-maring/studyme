// Quizzes: the kinds of question, how answers are marked, and what a student's attempts say.
// Questions come from the server's `quiz` action (backend/src/ai/actions.ts), which checks them;
// marking happens here, on the device. Multiple choice, true/false and fill-in-the-blank are marked
// automatically; for written answers the student compares with the model answer and marks
// themselves (right, partly right, or wrong), so marking costs no AI request and is never a guess.

export type QuestionType = 'mcq' | 'true_false' | 'fill_blank' | 'short_answer' | 'long_answer' | 'conceptual';
export type Difficulty = 'easy' | 'medium' | 'hard';

export type QuizQuestion =
  | { id: string; type: 'mcq'; question: string; options: string[]; answer: number; explanation: string }
  | { id: string; type: 'true_false'; question: string; answer: boolean; explanation: string }
  | { id: string; type: 'fill_blank'; question: string; answer: string; accept: string[]; explanation: string }
  | {
      id: string;
      type: 'short_answer' | 'long_answer' | 'conceptual';
      question: string;
      answer: string;
      keyPoints: string[];
      explanation: string;
    };

export type WrittenQuestion = Extract<QuizQuestion, { type: 'short_answer' | 'long_answer' | 'conceptual' }>;

/** What a quiz was made from. */
export type QuizSource =
  | { kind: 'note'; id: string; title: string }
  | { kind: 'folder'; id: string; title: string }
  | { kind: 'notes'; ids: string[]; title: string }
  // A learning-path topic's quiz: its results count towards the topic's mastery (lib/path-mastery.ts).
  // `noteId` is the topic's lesson, when it has one.
  | { kind: 'path_topic'; pathId: string; nodeId: string; noteId: string | null; title: string }
  // A note's Quiz tab (lib/tab-quiz.ts), with Quizzes turned on: the student's own questions.
  // Never a row in quizzes: data/quizzes.ts makes it from the tab. `title` is the note's.
  | { kind: 'tab'; noteId: string; tabId: string; title: string };

export type Mark = 'correct' | 'partial' | 'wrong';

/** One answer in an attempt: what the student gave, and its mark. */
export type QuizResponse = {
  questionId: string;
  /** The option picked (multiple choice), true/false, or the text written; null if skipped. */
  given: number | boolean | string | null;
  mark: Mark;
};

export type AttemptMode = 'all' | 'wrong';

export type QuizAttempt = {
  id: string;
  quizId: string;
  mode: AttemptMode;
  responses: QuizResponse[];
  /** Right answers, a partly right one counting half. */
  score: number;
  total: number;
  startedAt: string;
  finishedAt: string;
};

export const QUESTION_TYPES: { type: QuestionType; label: string; hint: string }[] = [
  { type: 'mcq', label: 'Multiple choice', hint: 'Pick one of four' },
  { type: 'true_false', label: 'True or false', hint: 'Is the statement right?' },
  { type: 'fill_blank', label: 'Fill in the blank', hint: 'The missing word' },
  { type: 'short_answer', label: 'Short answer', hint: 'A sentence or two' },
  { type: 'long_answer', label: 'Long answer', hint: 'Exam-style, a paragraph or more' },
  { type: 'conceptual', label: 'Conceptual', hint: 'Why and how: tests understanding' },
];

export const DIFFICULTIES: { value: Difficulty; label: string }[] = [
  { value: 'easy', label: 'Easy' },
  { value: 'medium', label: 'Medium' },
  { value: 'hard', label: 'Hard' },
];

export const QUESTION_COUNTS = [5, 10, 15, 20];

export const typeLabel = (type: QuestionType) => QUESTION_TYPES.find((t) => t.type === type)?.label ?? type;

/** Marked by the app (true), or by the student against the model answer (false). */
export const isAutoMarked = (q: QuizQuestion): boolean => q.type === 'mcq' || q.type === 'true_false' || q.type === 'fill_blank';

/** For comparing written words: lower case, letters and digits only, single spaces. */
const plainWords = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The mark for an automatically marked answer. */
export function markAnswer(q: QuizQuestion, given: number | boolean | string | null): Mark {
  if (given === null) return 'wrong';
  if (q.type === 'mcq') return given === q.answer ? 'correct' : 'wrong';
  if (q.type === 'true_false') return given === q.answer ? 'correct' : 'wrong';
  if (q.type === 'fill_blank') {
    const said = plainWords(String(given));
    return said !== '' && [q.answer, ...q.accept].some((a) => plainWords(a) === said) ? 'correct' : 'wrong';
  }
  throw new Error('Written answers are marked by the student.');
}

/** The right answer, as words to show. */
export function rightAnswer(q: QuizQuestion): string {
  if (q.type === 'mcq') return q.options[q.answer];
  if (q.type === 'true_false') return q.answer ? 'True' : 'False';
  return q.answer;
}

const POINTS: Record<Mark, number> = { correct: 1, partial: 0.5, wrong: 0 };

export function scoreOf(responses: QuizResponse[]): { score: number; total: number; percent: number } {
  const score = responses.reduce((sum, r) => sum + POINTS[r.mark], 0);
  const total = responses.length;
  return { score, total, percent: total === 0 ? 0 : Math.round((score / total) * 100) };
}

export const percentOf = (attempt: Pick<QuizAttempt, 'score' | 'total'>) =>
  attempt.total === 0 ? 0 : Math.round((attempt.score / attempt.total) * 100);

/**
 * The questions to practise again: those whose latest answer (in any attempt) wasn't fully right,
 * in quiz order. Answering one right in a retry takes it off the list.
 */
export function questionsToRetry(questions: QuizQuestion[], attempts: QuizAttempt[]): QuizQuestion[] {
  const latest = new Map<string, Mark>();
  for (const attempt of [...attempts].sort((a, b) => a.finishedAt.localeCompare(b.finishedAt))) {
    for (const r of attempt.responses) latest.set(r.questionId, r.mark);
  }
  return questions.filter((q) => {
    const mark = latest.get(q.id);
    return mark !== undefined && mark !== 'correct';
  });
}

/** How often each question was answered wrong (partly right counts as wrong), most first. */
export function troubleQuestions(questions: QuizQuestion[], attempts: QuizAttempt[], limit = 5): { question: QuizQuestion; wrong: number; asked: number }[] {
  const counts = new Map<string, { wrong: number; asked: number }>();
  for (const attempt of attempts) {
    for (const r of attempt.responses) {
      const c = counts.get(r.questionId) ?? { wrong: 0, asked: 0 };
      c.asked += 1;
      if (r.mark !== 'correct') c.wrong += 1;
      counts.set(r.questionId, c);
    }
  }
  return questions
    .map((question) => ({ question, ...(counts.get(question.id) ?? { wrong: 0, asked: 0 }) }))
    .filter((q) => q.wrong > 0)
    .sort((a, b) => b.wrong - a.wrong || b.wrong / b.asked - a.wrong / a.asked)
    .slice(0, limit);
}

/** A quiz's title from what it was made from, e.g. "Speedup quiz". */
export const quizTitle = (sourceTitle: string) => `${sourceTitle.trim() || 'Untitled'} quiz`;

/**
 * A note's Quiz tab as a quiz: its id (its attempts are kept under it, like any quiz's) and its
 * title, "Speedup quiz", or "Speedup · Exam check" for a tab with a title of its own.
 */
export const tabQuizId = (tabId: string) => `tab-${tabId}`;
export const tabIdOfQuiz = (quizId: string): string | null => (quizId.startsWith('tab-') ? quizId.slice(4) : null);
export const tabQuizTitle = (noteTitle: string, tabTitle: string) =>
  tabTitle.trim().toLowerCase() === 'quiz' || !tabTitle.trim() ? quizTitle(noteTitle) : `${noteTitle.trim() || 'Untitled'} · ${tabTitle.trim()}`;
