// Doing a step of a learning-path topic with another AI (ChatGPT, Claude, Gemini…): the prompt the
// student copies, and reading the answer they paste back. It works with any AI chat, connected to
// StudyMeAI or not, and uses no credits. The answers go through the same checks as StudyMe AI's own
// (backend src/ai/path-actions.ts and actions.ts): what doesn't pass is left out and counted.
import { readLooseJson } from './loose-json';
import { defaultKinds, LESSON_CONTEXT_CHARS, type GeneratedExercise } from './path-practice';
import type { StepKey } from './path-skip';
import { stringList, type CodingTest, type ExerciseKind, type LearningPath, type PathNode } from './paths';
import type { Difficulty, QuizQuestion } from './quiz';

/** What the other AI makes for a step. */
export type ExternalKind = 'lesson' | 'exercises' | 'quiz' | 'cards';

/** Revising is done with flashcards, which belong to the lesson; without one, with a quiz. */
export function externalKind(step: StepKey, hasLesson: boolean): ExternalKind {
  if (step === 'learn') return 'lesson';
  if (step === 'practise') return 'exercises';
  return step === 'revise' && hasLesson ? 'cards' : 'quiz';
}

/** The AI apps to open with the prompt. `fill`: the address that also writes the prompt in the chat. */
export const AI_APPS: { name: string; url: string; fill?: (prompt: string) => string }[] = [
  { name: 'ChatGPT', url: 'https://chatgpt.com/', fill: (prompt) => `https://chatgpt.com/?q=${encodeURIComponent(prompt)}` },
  { name: 'Claude', url: 'https://claude.ai/new', fill: (prompt) => `https://claude.ai/new?q=${encodeURIComponent(prompt)}` },
  { name: 'Gemini', url: 'https://gemini.google.com/app' },
];

/** Longest address to open with the prompt in it; a longer prompt is only copied, to paste. */
const MAX_URL = 6000;

export function appUrl(app: (typeof AI_APPS)[number], prompt: string): string {
  const filled = app.fill?.(prompt);
  return filled && filled.length <= MAX_URL ? filled : app.url;
}

// --- the prompts ------------------------------------------------------------------------------

export const QUIZ_COUNT = 10;
export const CARD_COUNT = 15;

/** In every prompt, so the prompt pasted back by mistake is recognised. */
const PASTE_BACK = 'I’ll paste your answer into my study app';

export type StepPromptInput = {
  path: LearningPath;
  node: PathNode;
  nodes: PathNode[];
  /** The topic's lesson, as text for an AI, when there is one. */
  lesson: string | null;
  /** Titles of the exercises the topic has already. */
  exercises: string[];
};

const LEVEL_WORDS: Record<LearningPath['level'], string> = {
  beginner: 'a beginner',
  intermediate: 'at an intermediate level',
  advanced: 'at an advanced level',
};

const bullets = (items: string[]) => items.map((i) => `- ${i}`).join('\n');

/** What every prompt says about the topic and the student. */
function about({ path, node, nodes }: StepPromptInput): string {
  const known = node.prereqIds.flatMap((id) => {
    const before = nodes.find((n) => n.id === id);
    return before?.state === 'completed' ? [before.title] : [];
  });
  const goal = path.goal && path.goal !== path.title ? ` My goal: ${path.goal}` : '';
  return [
    `Topic: ${node.title}`,
    node.description ? `About it: ${node.description}` : '',
    node.objectives.length ? `By the end I can:\n${bullets(node.objectives)}` : '',
    node.details.material.length ? `It should cover: ${node.details.material.join('; ')}` : '',
    known.length ? `I already know: ${known.join('; ')}` : '',
    `It is part of my learning path “${path.title}”.${goal}`,
    `I am ${LEVEL_WORDS[path.level]}.${path.preferences.style ? ` How I like to learn: ${path.preferences.style}.` : ''}`,
    'Write in the language of the topic’s name above.',
  ]
    .filter(Boolean)
    .join('\n');
}

const lessonPart = (lesson: string | null) => (lesson ? `\n\nMy lesson on it:\n"""\n${lesson.slice(0, LESSON_CONTEXT_CHARS)}\n"""` : '');

/** How to answer in JSON, so it can be copied whole and read back. */
const jsonAnswer = (shape: string) =>
  `Answer with one JSON code block and nothing else, in this shape:\n${shape}\n` +
  `Write formulas as $…$, with every backslash doubled (\\\\frac). ${PASTE_BACK}, so it has to be complete, valid JSON.`;

const EXERCISE_SHAPES: Record<ExerciseKind, string> = {
  mcq: '{"kind":"mcq","title":"…","prompt":"<the question>","options":["…","…","…","…"],"answer":<index 0-3 of the right option>,"explanation":"<why>","hints":["…"]}',
  coding:
    '{"kind":"coding","title":"…","prompt":"<what to write: the function, its inputs and what it returns, with one example>",' +
    '"language":"<language>","entry":"<the function name the tests call>","starterCode":"<the function with an empty body>",' +
    '"tests":[{"input":"<a call, e.g. add(2, 3)>","expected":"<the return value as JSON text, e.g. 5 or [1, 2]>",' +
    '"visible":true or false,"label":"<what it checks>"}],"solution":"<a complete, correct solution>",' +
    '"hints":["<a nudge, not the answer>","<a bigger nudge>"],"explanation":"<the idea behind it>"}',
  problem: '{"kind":"problem","title":"…","prompt":"<a problem to work out>","solution":"<a model answer with its working>","rubric":["<what a right answer must have>","…"],"hints":["…"]}',
  assignment: '{"kind":"assignment","title":"…","prompt":"<a practical task>","solution":"<an outline of a good answer>","rubric":["<what to check>","…"],"hints":["…"]}',
  mini_project:
    '{"kind":"mini_project","title":"…","prompt":"<a small thing to build or do, 1-2 hours>","rubric":["<a requirement it must meet>","…"],"hints":["<step 1>","<step 2>"],"solution":"<an outline of one good way>"}',
  project:
    '{"kind":"project","title":"…","prompt":"<a real project to build or do>","rubric":["<a requirement it must meet>","…"],"hints":["<milestone 1>","<milestone 2>"],"solution":"<an outline of one good way>"}',
};

function lessonPrompt(input: StepPromptInput): string {
  const { path, node } = input;
  const project = node.kind === 'project';
  const code = path.preferences.codeLanguage;
  return (
    `Write ${project ? 'a project brief' : 'a lesson'} for me to study.\n\n${about(input)}\n\n` +
    (project
      ? 'Use these headings, in this order:\n## In simple words\n## What to build\n## Step by step\n## How to check it\n## Key points\n\n'
      : 'Use these headings, in this order:\n## In simple words\n## In detail\n## Examples\n## Where it is used\n## Key concepts\n## Key points\n\n') +
    (project
      ? '- “Step by step”: the order to work in, with what to look out for; don’t do the project for me.\n'
      : '- “In detail”: the full explanation, with ### subheadings. “Examples”: worked examples, step by step.\n') +
    '- “Key points”: 4 to 10 short bullet points to remember.\n' +
    (code ? `- Use ${code} for code, in fenced code blocks.\n` : '') +
    '- Use Markdown: **bold** for key terms, and tables where they help. Write formulas as $…$.\n' +
    '- Be accurate: no invented facts, figures or links. If you are unsure of something, leave it out.\n\n' +
    `Answer with the ${project ? 'brief' : 'lesson'} only, all in one message. ${PASTE_BACK}.`
  );
}

function exercisesPrompt(input: StepPromptInput): string {
  const { path, node } = input;
  const kinds = defaultKinds(path, node);
  const code = path.preferences.codeLanguage;
  const count = node.kind === 'project' ? 1 : 4;
  return (
    `Make ${count === 1 ? 'a project' : `${count} exercises`} for me to practise on.\n\n${about(input)}\n` +
    `Difficulty: ${node.difficulty}.` +
    (input.exercises.length ? `\nI already have these, so make different ones: ${input.exercises.slice(0, 30).join('; ')}` : '') +
    lessonPart(input.lesson) +
    `\n\nUse only ${kinds.length === 1 ? 'this kind' : 'these kinds'}:\n${kinds.map((k) => `- ${EXERCISE_SHAPES[k]}`).join('\n')}\n\n` +
    (kinds.includes('mcq') ? '- Multiple choice: exactly 4 different options, one clearly right.\n' : '') +
    (kinds.includes('coding')
      ? `- Coding: in ${code}. 4 to 8 tests, each a call to the function with the value it returns; at least one visible and some hidden. Run the solution against them in your head: every test must pass.\n`
      : '') +
    (kinds.some((k) => k !== 'mcq' && k !== 'coding') ? '- Every other kind: at least 2 points in "rubric".\n' : '') +
    '- Never give the answer away in "prompt" or "hints".\n\n' +
    jsonAnswer('{"exercises":[ … ]}')
  );
}

function quizPrompt(input: StepPromptInput): string {
  return (
    `Make a quiz of ${QUIZ_COUNT} questions to check whether I know this.\n\n${about(input)}` +
    lessonPart(input.lesson) +
    '\n\nMix these kinds:\n' +
    '- {"type":"mcq","question":"…","options":["…","…","…","…"],"answer":<index 0-3 of the right option>,"explanation":"…"}\n' +
    '- {"type":"true_false","question":"<a statement>","answer":true or false,"explanation":"…"}\n' +
    '- {"type":"fill_blank","question":"<a sentence with ____ where one word or short phrase goes>","answer":"<that word or phrase>","accept":["<other right spellings>"],"explanation":"…"}\n\n' +
    '- One clear right answer to each question; no trick questions, and no two that ask the same thing.\n' +
    '- Multiple choice: exactly 4 different options. Fill in the blank: one blank, with its answer nowhere else in the sentence.\n' +
    '- “explanation”: why the answer is right, in 1 to 3 sentences.\n\n' +
    jsonAnswer('{"questions":[ … ]}')
  );
}

function cardsPrompt(input: StepPromptInput): string {
  return (
    `Make ${CARD_COUNT} flashcards for me to revise with.\n\n${about(input)}` +
    lessonPart(input.lesson) +
    '\n\n- One question on the front, a short answer on the back, one fact per card.\n- Cover the whole topic, the most important parts first.\n\n' +
    jsonAnswer('{"cards":[{"front":"…","back":"…"}, … ]}')
  );
}

const PROMPTS: Record<ExternalKind, (input: StepPromptInput) => string> = { lesson: lessonPrompt, exercises: exercisesPrompt, quiz: quizPrompt, cards: cardsPrompt };

export const stepPrompt = (kind: ExternalKind, input: StepPromptInput): string => PROMPTS[kind](input);

// --- the answers --------------------------------------------------------------------------------

export type Card = { front: string; back: string };
export type Answer =
  | { kind: 'lesson'; body: string; keyPoints: string[] }
  | { kind: 'exercises'; exercises: GeneratedExercise[]; dropped: number }
  | { kind: 'quiz'; questions: QuizQuestion[]; dropped: number }
  | { kind: 'cards'; cards: Card[]; dropped: number };

/** What a pasted answer holds, or what is wrong with it, in words for the student. */
export type ReadAnswer = { ok: true; answer: Answer } | { ok: false; problem: string };

const fail = (problem: string): ReadAnswer => ({ ok: false, problem });
const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** For telling options apart: 2 + 3 and 2 − 3 are different, unlike in `plain`. */
const same = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** Puts the options in a random order (AIs like to put the right one first), keeping it right. */
function shuffle(options: string[], answer: number, random: () => number): { options: string[]; answer: number } {
  const order = options.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return { options: order.map((i) => options[i]), answer: order.indexOf(answer) };
}

/** Four different options and which is right, or null. The right one may be given by its number or its text. */
function choices(rawOptions: unknown, rawAnswer: unknown, random: () => number) {
  const options = stringList(rawOptions, 10).map((o) => o.slice(0, 500));
  if (options.length !== 4 || new Set(options.map(same)).size !== 4) return null;
  const answer = typeof rawAnswer === 'string' ? options.findIndex((o) => same(o) === same(rawAnswer)) : rawAnswer;
  if (typeof answer !== 'number' || !Number.isInteger(answer) || answer < 0 || answer > 3) return null;
  return shuffle(options, answer, random);
}

/** Most text a lesson can have, like a note's for StudyMe AI. */
const MAX_LESSON = 100_000;
const MIN_LESSON = 200;

function readLesson(text: string): ReadAnswer {
  // All of it in a code block, with or without a sentence around that.
  const fenced = /^(?:[^`]{0,300}\n)?```(?:markdown|md)[ \t]*\n([\s\S]*)\n```(?:\n[^`]{0,300})?$/i.exec(text) ?? /^```[ \t]*\n([\s\S]*)\n```$/.exec(text);
  const answer = (fenced ? fenced[1] : text).trim();
  const first = answer.search(/^#{1,6}\s/m);
  const body = answer
    // "Here’s your lesson:" before its first heading.
    .slice(first > 0 && first <= 300 ? first : 0)
    // Marks ChatGPT leaves where it cited a page.
    .replace(/:contentReference\[[^\]]*\](?:\{[^}]*\})?/g, '')
    // The note has its own title.
    .replace(/^#\s+[^\n]*\n+/, '')
    .trim()
    .slice(0, MAX_LESSON);
  if (body.length < MIN_LESSON) return fail('That’s too short for a lesson. Copy the AI’s whole answer, then paste it here.');

  const lines = body.split('\n');
  const heading = (l: string) => /^#{1,6}\s+/.test(l);
  const at = lines.findIndex((l) => heading(l) && plain(l) === 'key points');
  const end = lines.findIndex((l, i) => i > at && heading(l));
  const keyPoints = at === -1 ? [] : lines.slice(at + 1, end === -1 ? undefined : end);
  return {
    ok: true,
    answer: {
      kind: 'lesson',
      body,
      keyPoints: keyPoints
        .filter((l) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(l))
        .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim())
        .filter(Boolean)
        .slice(0, 12),
    },
  };
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const normLang = (l: string) =>
  l
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/^(js|node|nodejs|node\.js)$/, 'javascript')
    .replace(/^(py|python3)$/, 'python');

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const DIFFICULTIES: readonly string[] = ['easy', 'medium', 'hard'];

/** One exercise, if it passes the checks for its kind. */
function checkExercise(raw: unknown, pathLanguage: string | null, usual: Difficulty, random: () => number): GeneratedExercise | null {
  if (!isObject(raw) || typeof raw.kind !== 'string' || !(raw.kind in EXERCISE_SHAPES)) return null;
  const kind = raw.kind as ExerciseKind;
  const title = clip(raw.title, 200);
  const prompt = clip(raw.prompt, 6000);
  if (!title || !prompt) return null;
  const difficulty = DIFFICULTIES.includes(raw.difficulty as string) ? (raw.difficulty as Difficulty) : usual;
  const hints = stringList(raw.hints, 5).map((h) => h.slice(0, 1000));
  const explanation = clip(raw.explanation, 3000);
  const base = { kind, title, prompt, language: null, difficulty };

  if (kind === 'mcq') {
    const picked = choices(raw.options, raw.answer, random);
    return picked && { ...base, spec: { ...picked, hints, explanation } };
  }

  if (kind === 'coding') {
    const language = normLang(clip(raw.language, 40) || (pathLanguage ?? ''));
    const entry = clip(raw.entry, 80);
    const solution = clip(raw.solution, 20_000);
    const starterCode = typeof raw.starterCode === 'string' ? raw.starterCode.trimEnd().slice(0, 5000) : '';
    if (!language || (pathLanguage && language !== normLang(pathLanguage)) || !IDENT.test(entry) || !solution) return null;
    // The question or the starting code mustn't give the answer away.
    if (starterCode.trim() === solution || (solution.length > 40 && prompt.includes(solution))) return null;
    const seen = new Set<string>();
    let tests = (Array.isArray(raw.tests) ? raw.tests : []).filter(isObject).flatMap((t): CodingTest[] => {
      const input = clip(t.input, 500);
      const expected = typeof t.expected === 'string' ? t.expected.trim() : JSON.stringify(t.expected ?? null);
      if (!input.includes(`${entry}(`) || !isJson(expected) || seen.has(input)) return [];
      seen.add(input);
      const label = clip(t.label, 100);
      return [{ visible: t.visible === true, input, expected, ...(label ? { label } : {}) }];
    });
    tests = tests.slice(0, 12);
    if (tests.length < 3) return null;
    // Some to see and some hidden, so code can't be written just for the ones shown.
    if (!tests.some((t) => t.visible)) tests[0] = { ...tests[0], visible: true };
    if (tests.every((t) => t.visible)) tests = tests.map((t, i) => (i >= Math.ceil(tests.length / 2) ? { ...t, visible: false } : t));
    return { ...base, language, spec: { entry, starterCode, tests, solution, hints, explanation } };
  }

  const rubric = stringList(raw.rubric, 12).map((r) => r.slice(0, 300));
  return rubric.length < 2 ? null : { ...base, spec: { rubric, hints, solution: clip(raw.solution, 10_000) } };
}

/** One quiz question, if it passes the checks for its type. */
function checkQuestion(raw: unknown, id: string, random: () => number): QuizQuestion | null {
  if (!isObject(raw)) return null;
  const question = clip(raw.question, 2000);
  const explanation = clip(raw.explanation, 3000);
  if (!question) return null;
  if (raw.type === 'mcq') {
    const picked = choices(raw.options, raw.answer, random);
    return picked && { id, type: 'mcq', question, ...picked, explanation };
  }
  if (raw.type === 'true_false') {
    const answer = typeof raw.answer === 'string' ? raw.answer.trim().toLowerCase() : raw.answer;
    if (answer === true || answer === 'true') return { id, type: 'true_false', question, answer: true, explanation };
    return answer === false || answer === 'false' ? { id, type: 'true_false', question, answer: false, explanation } : null;
  }
  if (raw.type === 'fill_blank') {
    const answer = clip(typeof raw.answer === 'number' ? String(raw.answer) : raw.answer, 200);
    const rest = ` ${plain(question.replace(/_{3,}/g, ' '))} `;
    // One blank, and the answer not written elsewhere in the sentence.
    if (!answer || (question.match(/_{3,}/g) ?? []).length !== 1 || (plain(answer) && rest.includes(` ${plain(answer)} `))) return null;
    const accept = [...new Set(stringList(raw.accept, 10))].filter((a) => same(a) !== same(answer)).slice(0, 5);
    return { id, type: 'fill_blank', question: question.replace(/_{3,}/, '____'), answer, accept, explanation };
  }
  return null;
}

/** The list in the answer: under its name, or the whole answer when the AI left the name out. */
function listIn(text: string, name: string): unknown[] | null {
  const value = readLooseJson(text);
  const list = isObject(value) ? value[name] : value;
  return Array.isArray(list) && list.length > 0 ? list : null;
}

/** The ones that pass, in order, without repeats, and how many were left out. */
function keep<T>(items: unknown[], check: (item: unknown, kept: number) => T | null, key: (item: T) => string): { kept: T[]; dropped: number } {
  const kept: T[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const made = check(item, kept.length);
    if (!made || seen.has(key(made))) continue;
    seen.add(key(made));
    kept.push(made);
  }
  return { kept, dropped: items.length - kept.length };
}

const GARBLED = 'This couldn’t be read. Copy the whole code block from the AI’s answer (it has a copy button), then paste it here. If it was cut short, ask the AI to send it again.';

/** Reads what the student pasted back for a step, with everything in it checked. */
export function readAnswer(kind: ExternalKind, pasted: string, topic: { language: string | null; difficulty: Difficulty; kinds: ExerciseKind[] }, random: () => number = Math.random): ReadAnswer {
  const text = pasted.replace(/\r\n/g, '\n').trim();
  if (!text) return fail('Paste the AI’s answer first.');
  if (text.includes(PASTE_BACK)) return fail('That’s the prompt, not the answer. Send it to your AI app first, then copy what it writes back.');
  if (kind === 'lesson') return readLesson(text);

  if (kind === 'exercises') {
    const items = listIn(text, 'exercises');
    if (!items) return fail(GARBLED);
    const { kept, dropped } = keep(
      items,
      (item) => {
        const made = checkExercise(item, topic.language, topic.difficulty, random);
        return made && topic.kinds.includes(made.kind) ? made : null;
      },
      (x) => plain(x.title) || x.title,
    );
    if (kept.length === 0) return fail('None of these exercises passed the checks. Ask the AI to follow the prompt exactly, then paste its new answer.');
    return { ok: true, answer: { kind, exercises: kept, dropped } };
  }

  if (kind === 'quiz') {
    const items = listIn(text, 'questions');
    if (!items) return fail(GARBLED);
    const { kept, dropped } = keep(items, (item, n) => checkQuestion(item, `q${n + 1}`, random), (q) => same(q.question));
    if (kept.length === 0) return fail('None of these questions passed the checks. Ask the AI to follow the prompt exactly, then paste its new answer.');
    return { ok: true, answer: { kind, questions: kept, dropped } };
  }

  const items = listIn(text, 'cards');
  if (!items) return fail(GARBLED);
  const { kept, dropped } = keep(
    items,
    (item): Card | null => {
      const card = isObject(item) ? { front: clip(item.front, 2000), back: clip(item.back, 5000) } : null;
      return card?.front && card.back ? card : null;
    },
    (c) => same(c.front),
  );
  if (kept.length === 0) return fail('There were no cards in that answer. Ask the AI to follow the prompt exactly, then paste its new answer.');
  return { ok: true, answer: { kind, cards: kept, dropped } };
}
