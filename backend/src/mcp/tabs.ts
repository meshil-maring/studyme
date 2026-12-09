import { randomUUID } from 'node:crypto';

import type { QuizQuestion } from '../ai/actions.ts';
import type { Db } from '../db/client.ts';
import { liveRow, liveRows, save, ToolError, type NoteRow } from './store.ts';

// A note's extra tabs, next to its notes in the app: "Key points", "Questions & answers" (shown
// with the answers hidden until tapped, and made into flashcards in one go), "Quiz" (questions the
// student answers in the app and gets checked) or any other title.
// Each is its own synced row (note_tabs), so an AI app adding one never clashes with the user
// editing the note. A Q&A tab's text is "Q: …" / "A: …" lines (lib/note-tabs.ts in the app reads
// it); a Quiz tab's is JSON, { questions, quizzes, memories } (lib/tab-quiz.ts in the app).

export type TabKind = 'key_points' | 'qa' | 'quiz' | 'custom';

export type NoteTabRow = {
  id: string;
  note_id: string;
  kind: TabKind;
  title: string;
  body: string;
  position: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export type QuestionAnswer = { question: string; answer: string };

export const MAX_TABS_PER_NOTE = 10;

export const DEFAULT_TAB_TITLES: Record<Exclude<TabKind, 'custom'>, string> = {
  key_points: 'Key points',
  qa: 'Questions & answers',
  quiz: 'Quiz',
};

/** Q&A as stored: "Q: …" then "A: …" (an answer may run over several lines), a blank line between. */
export function formatQuestions(items: QuestionAnswer[]): string {
  return items.map((qa) => `Q: ${qa.question.replace(/\s*\n\s*/g, ' ').trim()}\nA: ${qa.answer.trim()}`).join('\n\n');
}

/** The questions and answers in a Q&A tab's text. */
export function parseQuestions(body: string): QuestionAnswer[] {
  const out: QuestionAnswer[] = [];
  let current: QuestionAnswer | null = null;
  let inAnswer = false;
  for (const line of body.split('\n')) {
    const q = /^\s*Q:\s?(.*)$/.exec(line);
    const a = /^\s*A:\s?(.*)$/.exec(line);
    if (q) {
      if (current) out.push(current);
      current = { question: q[1].trim(), answer: '' };
      inAnswer = false;
    } else if (a && current && !inAnswer) {
      current.answer = a[1];
      inAnswer = true;
    } else if (current && inAnswer) {
      current.answer += `\n${line}`;
    } else if (current && line.trim()) {
      current.question += ` ${line.trim()}`;
    }
  }
  if (current) out.push(current);
  return out.map((qa) => ({ question: qa.question.trim(), answer: qa.answer.trim() })).filter((qa) => qa.question);
}

// ---------------------------------------------------------------------------------------------
// Quiz tabs. The questions keep their ids when the tab is changed: the app keeps each question's
// quiz scores and Memories (spaced repetition) schedule by it.

/** A Quiz tab's questions, and whether they also show in the app's Quizzes and Memories. */
export type TabQuiz = { questions: QuizQuestion[]; inQuizzes: boolean; inMemories: boolean };

/** A Quiz tab's question as AI apps write it and read it back: one shape, the fields its type needs. */
export type QuizQuestionInput = {
  id?: string;
  type: 'fill_blank' | 'mcq' | 'true_false' | 'short_answer';
  question: string;
  answer?: string;
  accept?: string[];
  options?: string[];
  correct?: number;
  is_true?: boolean;
  explanation?: string;
};

export const MAX_QUIZ_QUESTIONS = 200;
export const MAX_QUIZ_OPTIONS = 6;
const BLANK = '____';
const BLANKS = /_{3,}/g;

/** For comparing answers and options: lower case, letters and digits only, single spaces. */
const plainWords = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/** One stored question, if it has the shape of one ('' as id when it has none). */
function readStoredQuestion(item: unknown): QuizQuestion | null {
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

/** A Quiz tab's questions and switches, read the way the app reads them (lib/tab-quiz.ts parseTabQuiz). */
export function parseTabQuiz(body: string): TabQuiz {
  let value: unknown = null;
  try {
    value = JSON.parse(body);
  } catch {
    // Not a quiz (yet): no questions.
  }
  const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const seen = new Set<string>();
  const questions: QuizQuestion[] = [];
  (Array.isArray(v.questions) ? v.questions : []).forEach((item, i) => {
    const q = readStoredQuestion(item);
    if (!q) return;
    let id = q.id || `q${i + 1}`;
    while (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    questions.push({ ...q, id });
  });
  return { questions, inQuizzes: v.quizzes !== false, inMemories: v.memories !== false };
}

export function formatTabQuiz(quiz: TabQuiz): string {
  return JSON.stringify({ questions: quiz.questions, quizzes: quiz.inQuizzes, memories: quiz.inMemories });
}

/**
 * The sentence with the answer made into the blank, when it was written out in full ("The heart
 * pumps blood" with "blood" → "The heart pumps ____"), as whole words, case and spacing aside.
 */
function blankOut(sentence: string, answer: string): string {
  if (/_{3,}/.test(sentence)) return sentence;
  const escaped = answer.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  if (!escaped) return sentence;
  const match = new RegExp(`(^|[^\\p{L}\\p{N}])(${escaped})(?![\\p{L}\\p{N}])`, 'iu').exec(sentence);
  if (!match) return sentence;
  const start = match.index + match[1].length;
  return `${sentence.slice(0, start)}${BLANK}${sentence.slice(start + match[2].length)}`;
}

const problem = (n: number, text: string) => new ToolError(`Question ${n} of \`quiz_questions\`: ${text}`);

/** A question an AI app wrote, checked and tidied the way the app saves one (lib/tab-quiz.ts). */
function checkQuizQuestion(input: QuizQuestionInput, id: string, n: number): QuizQuestion {
  const question = input.question.trim();
  const explanation = input.explanation?.trim() ?? '';
  const answer = input.answer?.trim() ?? '';
  switch (input.type) {
    case 'fill_blank': {
      if (!answer) throw problem(n, 'a "fill_blank" question needs the missing words as `answer`.');
      const sentence = blankOut(question, answer);
      const blanks = sentence.match(BLANKS)?.length ?? 0;
      if (blanks === 0) throw problem(n, `put ${BLANK} in \`question\` where the missing words go.`);
      if (blanks > 1) throw problem(n, `use one blank (${BLANK}) in a question.`);
      const seen = new Set([plainWords(answer)]);
      const accept = (input.accept ?? [])
        .map((a) => a.trim())
        .filter((a) => {
          const key = plainWords(a);
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      return { id, type: 'fill_blank', question: sentence.replace(BLANKS, BLANK), answer, accept, explanation };
    }
    case 'mcq': {
      const written = (input.options ?? []).map((o) => o.trim());
      const options = written.filter(Boolean);
      if (options.length < 2 || options.length > MAX_QUIZ_OPTIONS) {
        throw problem(n, `a "mcq" question needs 2 to ${MAX_QUIZ_OPTIONS} \`options\`.`);
      }
      if (new Set(options.map(plainWords)).size !== options.length) throw problem(n, 'two of its `options` say the same.');
      // The right option by its index, or else by its words (empty options are left out).
      const right =
        input.correct !== undefined ? written[input.correct] : answer ? options.find((o) => plainWords(o) === plainWords(answer)) : undefined;
      const correct = right ? options.indexOf(right) : -1;
      if (correct < 0) throw problem(n, '`correct` must be the index (from 0) of the right option.');
      return { id, type: 'mcq', question, options, answer: correct, explanation };
    }
    case 'true_false': {
      const isTrue = input.is_true ?? (/^true$/i.test(answer) ? true : /^false$/i.test(answer) ? false : undefined);
      if (isTrue === undefined) throw problem(n, 'a "true_false" question needs `is_true`.');
      return { id, type: 'true_false', question, answer: isTrue, explanation };
    }
    case 'short_answer':
      if (!answer) throw problem(n, 'a "short_answer" question needs its model `answer`.');
      return { id, type: 'short_answer', question, answer, keyPoints: [], explanation };
  }
}

/**
 * The questions to keep in a Quiz tab, each with an id: the one passed back from get_note, else
 * that of a question already in the tab that asks the same, else a new one (never an id a question
 * had before, so a new question doesn't take over an old one's scores).
 */
function quizQuestions(inputs: QuizQuestionInput[], before: QuizQuestion[]): QuizQuestion[] {
  const made = inputs.map((input, i) => checkQuizQuestion(input, '', i + 1));
  const oldIds = new Set(before.map((q) => q.id));
  const ids = new Map<number, string>();
  const used = new Set<string>();
  const keep = (i: number, id: string | undefined) => {
    if (!id || ids.has(i) || !oldIds.has(id) || used.has(id)) return;
    ids.set(i, id);
    used.add(id);
  };
  // First the ids passed back, then the ids of the questions already there that ask the same.
  inputs.forEach((input, i) => keep(i, input.id?.trim()));
  const oldWords = before.map((q) => plainWords(q.question));
  made.forEach((q, i) => {
    const words = plainWords(q.question);
    keep(i, before.find((old, k) => !used.has(old.id) && oldWords[k] === words)?.id);
  });
  const fresh = () => {
    let id: string;
    do id = randomUUID().slice(0, 8);
    while (used.has(id) || oldIds.has(id));
    used.add(id);
    return id;
  };
  return made.map((q, i) => ({ ...q, id: ids.get(i) ?? fresh() }));
}

/** A Quiz tab's question as AI apps see it: the shape they write, so it can be passed back. */
function quizQuestionView(q: QuizQuestion) {
  const explanation = q.explanation ? { explanation: q.explanation } : {};
  switch (q.type) {
    case 'fill_blank':
      return { id: q.id, type: q.type, question: q.question, answer: q.answer, ...(q.accept.length ? { accept: q.accept } : {}), ...explanation };
    case 'mcq':
      return { id: q.id, type: q.type, question: q.question, options: q.options, correct: q.answer, ...explanation };
    case 'true_false':
      return { id: q.id, type: q.type, question: q.question, is_true: q.answer, ...explanation };
    default:
      return { id: q.id, type: 'short_answer' as const, question: q.question, answer: q.answer, ...explanation };
  }
}

function tabText(tab: NoteTabRow) {
  if (tab.kind === 'qa') return { questions: parseQuestions(tab.body) };
  if (tab.kind === 'quiz') {
    const quiz = parseTabQuiz(tab.body);
    return { questions: quiz.questions.map(quizQuestionView), inQuizzes: quiz.inQuizzes, inMemories: quiz.inMemories };
  }
  return { content: tab.body };
}

/** A tab as AI apps see it: Q&A and quiz questions as a list, the others as text. */
export function tabView(tab: NoteTabRow) {
  return { id: tab.id, kind: tab.kind, title: tab.title, ...tabText(tab), createdBy: tab.created_by };
}

export async function noteTabs(db: Db, userId: string, noteId: string): Promise<NoteTabRow[]> {
  return (await liveRows<NoteTabRow>(db, userId, 'note_tabs'))
    .filter((t) => t.note_id === noteId)
    .sort((a, b) => a.position - b.position || a.created_at.localeCompare(b.created_at));
}

type TabText = {
  content?: string;
  questions?: QuestionAnswer[];
  quizQuestions?: QuizQuestionInput[];
  inQuizzes?: boolean;
  inMemories?: boolean;
};

/** Each kind of tab takes its own fields: say so, rather than drop what was sent. */
function checkFields(kind: TabKind, text: TabText) {
  const forQuiz = text.quizQuestions !== undefined || text.inQuizzes !== undefined || text.inMemories !== undefined;
  if (kind !== 'quiz' && forQuiz) throw new ToolError('`quiz_questions`, `in_quizzes` and `in_memories` are for a "quiz" tab.');
  if (kind === 'quiz' && (text.questions?.length || text.content?.trim())) {
    throw new ToolError('A "quiz" tab takes its questions as `quiz_questions` (`questions` is for "qa" tabs, `content` for the others).');
  }
}

/**
 * Whether the student's plan lets questions go into Memories (src/plans/features.ts), and what to say
 * when it doesn't. Without it a new quiz stays out of Memories, and one already in stays in.
 */
export type MemoriesRule = { allowed: true } | { allowed: false; message: string };

const MEMORIES_ALLOWED: MemoriesRule = { allowed: true };

/** A Quiz tab's text: the questions and switches given, the rest as they were (`before`). */
function quizBody(text: TabText, before: TabQuiz | null, memories: MemoriesRule): string {
  if (!before && !text.quizQuestions?.length) throw new ToolError('A "quiz" tab needs `quiz_questions`.');
  const wasIn = before?.inMemories ?? false;
  if (!memories.allowed && text.inMemories === true && !wasIn) {
    throw new ToolError(`${memories.message} Leave \`in_memories\` out (or false), and tell the student.`);
  }
  return formatTabQuiz({
    questions: text.quizQuestions ? quizQuestions(text.quizQuestions, before?.questions ?? []) : (before?.questions ?? []),
    inQuizzes: text.inQuizzes ?? before?.inQuizzes ?? true,
    inMemories: text.inMemories ?? (before ? wasIn : memories.allowed),
  });
}

function tabBody(kind: TabKind, text: TabText, memories: MemoriesRule = MEMORIES_ALLOWED): string {
  if (kind === 'qa') {
    if (!text.questions?.length) throw new ToolError('A questions & answers tab needs `questions`.');
    return formatQuestions(text.questions);
  }
  if (kind === 'quiz') return quizBody(text, null, memories);
  if (!text.content?.trim()) throw new ToolError('This tab needs `content`.');
  return text.content.trim();
}

export async function addTab(
  db: Db,
  userId: string,
  input: { noteId: string; kind: TabKind; title?: string } & TabText,
  createdBy: string,
  memories: MemoriesRule = MEMORIES_ALLOWED,
) {
  const note = await liveRow<NoteRow>(db, userId, 'notes', input.noteId);
  if (!note) throw new ToolError(`No note with id ${input.noteId}. Use list_notes to find notes.`);
  const existing = await noteTabs(db, userId, note.id);
  if (existing.length >= MAX_TABS_PER_NOTE) {
    throw new ToolError(`A note can have up to ${MAX_TABS_PER_NOTE} tabs. Update or delete one first.`);
  }
  const title = input.title?.trim() || (input.kind === 'custom' ? '' : DEFAULT_TAB_TITLES[input.kind]);
  if (!title) throw new ToolError('A custom tab needs a `title`, e.g. "Formulas".');
  checkFields(input.kind, input);
  const now = new Date().toISOString();
  const row: NoteTabRow = {
    id: randomUUID(),
    note_id: note.id,
    kind: input.kind,
    title,
    body: tabBody(input.kind, input, memories),
    position: existing.reduce((max, t) => Math.max(max, t.position), -1) + 1,
    created_by: createdBy,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  await save(db, userId, [{ table: 'note_tabs', id: row.id, data: row }]);
  return { tabId: row.id, note: note.title, title: row.title };
}

export async function updateTab(
  db: Db,
  userId: string,
  tabId: string,
  change: { title?: string } & TabText,
  memories: MemoriesRule = MEMORIES_ALLOWED,
) {
  const tab = await liveRow<NoteTabRow>(db, userId, 'note_tabs', tabId);
  if (!tab) throw new ToolError(`No tab with id ${tabId}. get_note lists a note's tabs.`);
  checkFields(tab.kind, change);
  const body =
    tab.kind === 'quiz'
      ? change.quizQuestions !== undefined || change.inQuizzes !== undefined || change.inMemories !== undefined
        ? quizBody(change, parseTabQuiz(tab.body), memories)
        : tab.body
      : (tab.kind === 'qa' ? change.questions !== undefined : change.content !== undefined)
        ? tabBody(tab.kind, change)
        : tab.body;
  const next: NoteTabRow = {
    ...tab,
    title: change.title?.trim() || tab.title,
    body,
    updated_at: new Date().toISOString(),
  };
  await save(db, userId, [{ table: 'note_tabs', id: tab.id, data: next }]);
  return { tabId: tab.id, title: next.title };
}

export async function deleteTabs(db: Db, userId: string, tabIds: string[]) {
  const all = await liveRows<NoteTabRow>(db, userId, 'note_tabs');
  const tabs = tabIds.map((id) => {
    const tab = all.find((t) => t.id === id);
    if (!tab) throw new ToolError(`No tab with id ${id}. get_note lists a note's tabs.`);
    return tab;
  });
  const now = new Date().toISOString();
  await save(
    db,
    userId,
    tabs.map((t) => ({ table: 'note_tabs' as const, id: t.id, data: { ...t, deleted_at: now, updated_at: now } })),
  );
  return { tabsDeleted: tabs.map((t) => t.title) };
}
