// A note's Quiz tab (lib/note-tabs.ts, kind 'quiz'): the student's own questions to answer and
// check: fill in the blank (typed), multiple choice, true or false, and written answers. The
// tab's text is JSON, { questions, quizzes, memories }: the two switches say whether its questions
// also show in Quizzes (as a quiz of their own, data/quizzes.ts) and in Memories (spaced
// repetition, lib/memories.ts). The server reads and writes the same (backend/src/mcp/tabs.ts).
//
// Each question keeps its id when edited, so its quiz scores and Memories schedule stay with it.

import { randomUUID } from 'expo-crypto';

import type { IconName } from '@/components/ui';
import { mendLatexDeep } from '@/lib/math-text';
import type { QuizQuestion } from '@/lib/quiz';

export type TabQuiz = { questions: QuizQuestion[]; inQuizzes: boolean; inMemories: boolean };

/** The kinds a student writes, in the order they are offered. Written answers are marked by the student. */
export type TabQuestionType = 'fill_blank' | 'mcq' | 'true_false' | 'short_answer';

export const TAB_QUESTION_TYPES: { type: TabQuestionType; label: string; icon: IconName }[] = [
  { type: 'fill_blank', label: 'Fill in the blank', icon: 'create-outline' },
  { type: 'mcq', label: 'Multiple choice', icon: 'list-outline' },
  { type: 'true_false', label: 'True or false', icon: 'checkmark-done-outline' },
  { type: 'short_answer', label: 'Written answer', icon: 'document-text-outline' },
];

/** Where the missing words go in a fill-in-the-blank sentence. */
export const BLANK = '____';
const BLANKS = /_{3,}/g;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 6;
/** The most questions one tab keeps (the server takes no more either). */
export const MAX_TAB_QUESTIONS = 200;

/** The kind the editor shows a question as: AI quizzes' long and conceptual answers are written answers too. */
export const editorType = (q: QuizQuestion): TabQuestionType =>
  q.type === 'long_answer' || q.type === 'conceptual' ? 'short_answer' : q.type;

/** For comparing answers and options: lower case, letters and digits only, single spaces. */
const plainWords = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const str = (value: unknown) => (typeof value === 'string' ? value : '');
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/** One stored question, if it has the shape of one ('' as id when it has none). */
function readQuestion(item: unknown): QuizQuestion | null {
  if (!item || typeof item !== 'object') return null;
  const q = item as Record<string, unknown>;
  const base = { id: str(q.id).trim(), question: str(q.question), explanation: str(q.explanation) };
  switch (q.type) {
    case 'fill_blank':
      return { ...base, type: 'fill_blank', answer: str(q.answer), accept: strings(q.accept) };
    case 'mcq': {
      const options = strings(q.options);
      if (options.length === 0) return null;
      const answer = typeof q.answer === 'number' && Number.isInteger(q.answer) && q.answer >= 0 && q.answer < options.length ? q.answer : 0;
      return { ...base, type: 'mcq', options, answer };
    }
    case 'true_false':
      return { ...base, type: 'true_false', answer: q.answer !== false };
    case 'short_answer':
    case 'long_answer':
    case 'conceptual':
      return { ...base, type: q.type, answer: str(q.answer), keyPoints: strings(q.keyPoints) };
    default:
      return null;
  }
}

/** A Quiz tab's questions and switches, from its text. Text that isn't a quiz reads as an empty one. */
export function parseTabQuiz(body: string): TabQuiz {
  let value: unknown = null;
  try {
    value = mendLatexDeep(JSON.parse(body) as unknown);
  } catch {
    // Not a quiz (yet): no questions.
  }
  const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const seen = new Set<string>();
  const questions: QuizQuestion[] = [];
  (Array.isArray(v.questions) ? v.questions : []).forEach((item, i) => {
    const q = readQuestion(item);
    if (!q) return;
    // Every question needs an id of its own: its scores and schedule are kept by it.
    let id = q.id || `q${i + 1}`;
    while (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    questions.push({ ...q, id });
  });
  return { questions, inQuizzes: v.quizzes !== false, inMemories: v.memories !== false };
}

/** A Quiz tab's text. */
export function formatTabQuiz(quiz: TabQuiz): string {
  return JSON.stringify({ questions: quiz.questions, quizzes: quiz.inQuizzes, memories: quiz.inMemories });
}

/** An id for a new question: only needs to differ from the others in its tab. */
export const newQuestionId = () => randomUUID().slice(0, 8);

/** A new, empty question of a kind. */
export function emptyQuestion(type: TabQuestionType, id: string): QuizQuestion {
  switch (type) {
    case 'fill_blank':
      return { id, type, question: '', answer: '', accept: [], explanation: '' };
    case 'mcq':
      return { id, type, question: '', options: ['', '', '', ''], answer: 0, explanation: '' };
    case 'true_false':
      return { id, type, question: '', answer: true, explanation: '' };
    case 'short_answer':
      return { id, type, question: '', answer: '', keyPoints: [], explanation: '' };
  }
}

/** A fill-in-the-blank sentence with the missing words put back in. */
export const filledIn = (sentence: string, answer: string) => (answer.trim() ? sentence.replace(BLANKS, answer.trim()) : sentence);

/**
 * The question as another kind, keeping what it can: the blank's answer becomes the right option
 * (or the model answer), the sentence filled in becomes a true statement, and back again.
 */
export function convertQuestion(q: QuizQuestion, to: TabQuestionType): QuizQuestion {
  if (editorType(q) === to) return q;
  const { id, explanation } = q;
  // What the right answer says, in words.
  const right = q.type === 'mcq' ? (q.options[q.answer] ?? '') : q.type === 'true_false' ? '' : q.answer;
  switch (to) {
    case 'fill_blank':
      return { id, type: to, question: q.question, answer: q.type === 'fill_blank' || q.type === 'mcq' ? right : '', accept: [], explanation };
    case 'mcq': {
      const options = [right, '', '', ''];
      return { id, type: to, question: q.question, options: q.type === 'true_false' ? ['True', 'False'] : options, answer: q.type === 'true_false' && !q.answer ? 1 : 0, explanation };
    }
    case 'true_false':
      return { id, type: to, question: q.type === 'fill_blank' ? filledIn(q.question, q.answer) : q.question, answer: true, explanation };
    case 'short_answer':
      return {
        id,
        type: to,
        question: q.question,
        answer: q.type === 'true_false' ? (q.answer ? 'True' : 'False') : right,
        keyPoints: q.type === 'short_answer' || q.type === 'long_answer' || q.type === 'conceptual' ? q.keyPoints : [],
        explanation,
      };
  }
}

/** Nothing written in it at all: such questions are left out when the tab is saved. */
export function isEmptyQuestion(q: QuizQuestion): boolean {
  const options = q.type === 'mcq' ? q.options.join('') : '';
  const answer = q.type === 'fill_blank' || q.type === 'short_answer' || q.type === 'long_answer' || q.type === 'conceptual' ? q.answer : '';
  return !`${q.question}${options}${answer}${q.explanation}`.trim();
}

/** Where `answer` is in `sentence` as whole words (case and spacing aside), or null. */
function findWords(sentence: string, answer: string): { start: number; end: number } | null {
  const escaped = answer.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  if (!escaped) return null;
  const match = new RegExp(`(^|[^\\p{L}\\p{N}])(${escaped})(?![\\p{L}\\p{N}])`, 'iu').exec(sentence);
  if (!match) return null;
  const start = match.index + match[1].length;
  return { start, end: start + match[2].length };
}

/**
 * The sentence with the answer made into the blank, when it was written out in full ("The heart
 * pumps blood" with "heart" → "The ____ pumps blood"). Unchanged if it has a blank already or the
 * answer isn't in it.
 */
export function blankOut(sentence: string, answer: string): string {
  if (/_{3,}/.test(sentence)) return sentence;
  const found = findWords(sentence, answer);
  return found ? `${sentence.slice(0, found.start)}${BLANK}${sentence.slice(found.end)}` : sentence;
}

/** What still has to be written for a question to be used, or null if it is ready. */
export function questionProblem(q: QuizQuestion): string | null {
  switch (q.type) {
    case 'fill_blank': {
      const sentence = blankOut(q.question.trim(), q.answer);
      if (!sentence) return 'Write the sentence.';
      const blanks = sentence.match(BLANKS)?.length ?? 0;
      if (blanks === 0) return q.answer.trim() ? `Put ${BLANK} where the missing words go.` : `Put ${BLANK} where the missing words go, and write them as the answer.`;
      if (blanks > 1) return `Use one blank (${BLANK}) in a question.`;
      if (!q.answer.trim()) return 'Write the missing words as the answer.';
      return null;
    }
    case 'mcq': {
      if (!q.question.trim()) return 'Write the question.';
      const filled = q.options.map((o) => o.trim()).filter(Boolean);
      if (filled.length < MIN_OPTIONS) return 'Write at least two options.';
      if (!q.options[q.answer]?.trim()) return 'Pick the right answer.';
      if (new Set(filled.map(plainWords)).size !== filled.length) return 'Two options say the same.';
      return null;
    }
    case 'true_false':
      return q.question.trim() ? null : 'Write the statement.';
    default:
      if (!q.question.trim()) return 'Write the question.';
      return q.answer.trim() ? null : 'Write the answer.';
  }
}

/**
 * A question as it is saved: trimmed, a fill-in-the-blank's sentence blanked if it was written in
 * full, other accepted answers without repeats, and a multiple choice without its empty options.
 * Only for questions without a problem (questionProblem).
 */
export function finishQuestion(q: QuizQuestion): QuizQuestion {
  const question = q.question.trim();
  const explanation = q.explanation.trim();
  switch (q.type) {
    case 'fill_blank': {
      const answer = q.answer.trim();
      const seen = new Set([plainWords(answer)]);
      const accept = q.accept
        .map((a) => a.trim())
        .filter((a) => {
          const key = plainWords(a);
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      return { ...q, question: blankOut(question, answer).replace(BLANKS, BLANK), answer, accept, explanation };
    }
    case 'mcq': {
      const kept = q.options.map((option, i) => ({ option: option.trim(), right: i === q.answer })).filter((o) => o.option);
      return { ...q, question, options: kept.map((o) => o.option), answer: Math.max(0, kept.findIndex((o) => o.right)), explanation };
    }
    case 'true_false':
      return { ...q, question, explanation };
    default:
      return { ...q, question, answer: q.answer.trim(), keyPoints: q.keyPoints.map((k) => k.trim()).filter(Boolean), explanation };
  }
}

/** "Accept also" as the student types it: answers separated by commas or semicolons. */
export const parseAccepted = (text: string) => text.split(/[,;]/).map((a) => a.trim()).filter(Boolean);

/** A fill-in-the-blank sentence in parts: the text before the blank and after it. */
export function blankParts(sentence: string): { before: string; after: string } | null {
  const match = /_{3,}/.exec(sentence);
  return match ? { before: sentence.slice(0, match.index), after: sentence.slice(match.index + match[0].length) } : null;
}

/**
 * A multiple choice question with its options in another order (the student may have written the
 * right one first), the right answer following. `random` is for tests.
 */
export function shuffleChoices(q: QuizQuestion, random: () => number = Math.random): QuizQuestion {
  if (q.type !== 'mcq') return q;
  const order = q.options.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return { ...q, options: order.map((i) => q.options[i]), answer: order.indexOf(q.answer) };
}
