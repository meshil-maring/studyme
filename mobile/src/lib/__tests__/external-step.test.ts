import { appUrl, AI_APPS, externalKind, readAnswer, stepPrompt, type Answer, type StepPromptInput } from '@/lib/external-step';
import { readLooseJson } from '@/lib/loose-json';
import { DEFAULT_AVAILABILITY, DEFAULT_CRITERIA, DEFAULT_PREFERENCES, type LearningPath, type PathNode } from '@/lib/paths';

const path: LearningPath = {
  id: 'p',
  title: 'Python for data',
  goal: 'Analyse data for my research',
  subject: '',
  level: 'beginner',
  target: 'advanced',
  availability: DEFAULT_AVAILABILITY,
  preferences: { ...DEFAULT_PREFERENCES, style: 'examples first', codeLanguage: 'python' },
  status: 'active',
  folderId: null,
  deckId: null,
  startDate: null,
  endDate: null,
  pausedAt: null,
  createdBy: null,
  createdAt: '',
  updatedAt: '',
};
const node = (over: Partial<PathNode>): PathNode => ({
  id: 'a',
  pathId: 'p',
  parentId: null,
  kind: 'topic',
  position: 0,
  title: 'Loops',
  description: 'Doing things again and again',
  objectives: ['Write a for loop'],
  prereqIds: [],
  details: { material: ['range()'], activities: [] },
  criteria: DEFAULT_CRITERIA,
  estMinutes: 60,
  difficulty: 'easy',
  state: 'not_started',
  noteId: null,
  origin: 'ai',
  startedAt: null,
  completedAt: null,
  createdAt: '',
  updatedAt: '',
  ...over,
});
const before = node({ id: 'b', title: 'Variables', state: 'completed' });
const topic = node({ prereqIds: ['b'] });
const input = (over: Partial<StepPromptInput> = {}): StepPromptInput => ({ path, node: topic, nodes: [before, topic], lesson: null, exercises: [], ...over });
const about = { language: 'python', difficulty: 'easy' as const, kinds: ['coding', 'mcq', 'mini_project'] as ('coding' | 'mcq' | 'mini_project')[] };
/** Keeps the options in the order given (each swap is with itself). */
const inOrder = () => 0.999;

function read<K extends Answer['kind']>(kind: K, text: string): Extract<Answer, { kind: K }> {
  const result = readAnswer(kind, text, about, inOrder);
  if (!result.ok) throw new Error(result.problem);
  return result.answer as Extract<Answer, { kind: K }>;
}
const problem = (kind: Answer['kind'], text: string) => {
  const result = readAnswer(kind, text, about, inOrder);
  return result.ok ? null : result.problem;
};

describe('the prompt to copy for a step', () => {
  it('says what the topic is, what the student knows and how they learn', () => {
    const prompt = stepPrompt('lesson', input());
    for (const part of ['Topic: Loops', 'Doing things again and again', '- Write a for loop', 'range()', 'I already know: Variables', 'Analyse data for my research', 'a beginner', 'examples first', '## Key points', 'python'])
      expect(prompt).toContain(part);
  });

  it('asks for the kinds of exercise the path uses, different from the ones there are', () => {
    const prompt = stepPrompt('exercises', input({ exercises: ['Count to ten'] }));
    expect(prompt).toContain('"kind":"coding"');
    expect(prompt).not.toContain('"kind":"assignment"');
    expect(prompt).toContain('make different ones: Count to ten');
    expect(stepPrompt('exercises', input({ node: node({ kind: 'project' }) }))).toContain('"kind":"project"');
  });

  it('gives the lesson to quiz on, when there is one', () => {
    expect(stepPrompt('quiz', input())).not.toContain('My lesson on it');
    expect(stepPrompt('quiz', input({ lesson: 'A loop repeats.' }))).toContain('A loop repeats.');
  });

  it('makes cards to revise with from the lesson, or a quiz without one', () => {
    expect(externalKind('learn', false)).toBe('lesson');
    expect(externalKind('practise', false)).toBe('exercises');
    expect(externalKind('quiz', true)).toBe('quiz');
    expect(externalKind('revise', true)).toBe('cards');
    expect(externalKind('revise', false)).toBe('quiz');
  });

  it('writes a short prompt into the chat where the app can, and only opens the app for a long one', () => {
    const [chatgpt, claude, gemini] = AI_APPS;
    expect(appUrl(chatgpt, 'Hi & bye')).toBe('https://chatgpt.com/?q=Hi%20%26%20bye');
    expect(appUrl(claude, 'Hi')).toBe('https://claude.ai/new?q=Hi');
    expect(appUrl(gemini, 'Hi')).toBe('https://gemini.google.com/app');
    expect(appUrl(chatgpt, 'x'.repeat(9000))).toBe('https://chatgpt.com/');
  });
});

describe('reading the answer', () => {
  it('knows an empty box and the prompt itself from an answer', () => {
    expect(problem('lesson', '  ')).toContain('Paste the AI’s answer first');
    for (const kind of ['lesson', 'exercises', 'quiz', 'cards'] as const) {
      expect(problem(kind, stepPrompt(kind, input()))).toContain('That’s the prompt, not the answer');
    }
  });

  it('takes a lesson with its key points, without its title or the marks of a chat', () => {
    const text = `\`\`\`markdown\n# Loops\n\n## In simple words\n${'A loop repeats steps. '.repeat(12)}:contentReference[oaicite:0]{index=0}\n\n### Key points:\n- It **repeats**\n2. It stops\nNot a point\n\n## Related topics\n- Functions\n\`\`\``;
    const lesson = read('lesson', text);
    expect(lesson.body.startsWith('## In simple words')).toBe(true);
    expect(lesson.body).not.toContain('oaicite');
    expect(lesson.keyPoints).toEqual(['It **repeats**', 'It stops']);
    expect(problem('lesson', 'A loop repeats.')).toContain('too short');
    const body = `## In simple words\n${'A loop repeats steps. '.repeat(12)}\n\n\`\`\`python\nfor i in range(3): print(i)\n\`\`\`\n\nThat is all.`;
    expect(read('lesson', `Here’s your lesson:\n\n# Loops\n\n${body}`).body).toBe(body);
    expect(read('lesson', `Sure!\n\`\`\`markdown\n${body}\n\`\`\`\nAnything else?`).body).toBe(body);
  });

  it('keeps the exercises that pass the checks, with some tests hidden, and counts the rest', () => {
    const coding = {
      kind: 'coding',
      title: 'Double it',
      prompt: 'Write double(n).',
      language: 'Python 3',
      entry: 'double',
      starterCode: 'def double(n):\n    pass\n',
      tests: [
        { input: 'double(1)', expected: '2', visible: true },
        { input: 'double(2)', expected: 4, visible: true },
        { input: 'double(0)', expected: '0', visible: true },
        { input: 'other(0)', expected: '0', visible: true },
      ],
      solution: 'def double(n):\n    return n * 2',
      hints: ['Multiply'],
    };
    const mcq = { kind: 'mcq', title: 'Which repeats?', prompt: 'Pick one', options: ['if', 'for', 'def', 'import'], answer: 'for' };
    const answer = JSON.stringify({ exercises: [coding, mcq, { ...mcq, title: 'Two the same', options: ['a', 'A', 'b', 'c'], answer: 0 }, { kind: 'assignment', title: 'x', prompt: 'y', rubric: ['a', 'b'] }, { kind: 'mini_project', title: 'No rubric', prompt: 'y' }] });
    const { exercises, dropped } = read('exercises', `Here you go:\n\`\`\`json\n${answer}\n\`\`\`\nGood luck!`);
    expect(exercises.map((x) => x.title)).toEqual(['Double it', 'Which repeats?']);
    expect(dropped).toBe(3);
    expect(exercises[0]).toMatchObject({ language: 'python', difficulty: 'easy' });
    expect(exercises[0].spec.tests).toEqual([
      { visible: true, input: 'double(1)', expected: '2' },
      { visible: true, input: 'double(2)', expected: '4' },
      { visible: false, input: 'double(0)', expected: '0' },
    ]);
    expect(exercises[1].spec).toMatchObject({ options: ['if', 'for', 'def', 'import'], answer: 1 });
  });

  it('keeps the questions with one clear answer', () => {
    const questions = [
      { type: 'mcq', question: 'Which repeats?', options: ['if', 'for', 'def', 'import'], answer: 1, explanation: 'It loops.' },
      { type: 'mcq', question: 'Which repeats? ', options: ['if', 'for', 'def', 'import'], answer: 1 },
      { type: 'mcq', question: 'No right one', options: ['a', 'b', 'c', 'd'], answer: 4 },
      { type: 'true_false', question: 'A loop repeats.', answer: 'True' },
      { type: 'fill_blank', question: 'A ______ loop counts.', answer: 'for', accept: ['FOR', 'a for'] },
      { type: 'fill_blank', question: 'A for loop is a ____ loop.', answer: 'for' },
      { type: 'short_answer', question: 'Why?', answer: 'Because' },
    ];
    const quiz = read('quiz', JSON.stringify(questions)); // the list alone, without "questions"
    expect(quiz.questions).toEqual([
      { id: 'q1', type: 'mcq', question: 'Which repeats?', options: ['if', 'for', 'def', 'import'], answer: 1, explanation: 'It loops.' },
      { id: 'q2', type: 'true_false', question: 'A loop repeats.', answer: true, explanation: '' },
      { id: 'q3', type: 'fill_blank', question: 'A ____ loop counts.', answer: 'for', accept: ['a for'], explanation: '' },
    ]);
    expect(quiz.dropped).toBe(4);
  });

  it('puts the right option in a random place, keeping it right', () => {
    const text = JSON.stringify({ questions: [{ type: 'mcq', question: 'Which?', options: ['right', 'b', 'c', 'd'], answer: 0 }] });
    const result = readAnswer('quiz', text, about, () => 0);
    if (!result.ok || result.answer.kind !== 'quiz') throw new Error('not read');
    const [q] = result.answer.questions;
    expect(q.type === 'mcq' && q.options[q.answer]).toBe('right');
    expect(q.type === 'mcq' && q.answer).not.toBe(0);
  });

  it('reads cards, leaving out empty and repeated ones', () => {
    const cards = read('cards', '{"cards":[{"front":"What is a loop?","back":"Steps that repeat"},{"front":"what is a loop?","back":"x"},{"front":"","back":"y"}]}');
    expect(cards).toEqual({ kind: 'cards', cards: [{ front: 'What is a loop?', back: 'Steps that repeat' }], dropped: 2 });
  });

  it('says what to do about an answer it can’t read', () => {
    expect(problem('quiz', 'Sure! Here is your quiz.')).toContain('couldn’t be read');
    expect(problem('quiz', '{"questions":[{"type":"mcq","quest')).toContain('couldn’t be read');
    expect(problem('quiz', '{"questions":[{"type":"essay","question":"Why?"}]}')).toContain('None of these questions passed');
  });
});

describe('reading JSON copied from a chat', () => {
  it('takes formulas whether or not their backslashes were doubled', () => {
    expect(readLooseJson(String.raw`{"a":"$\frac{1}{2} \times \theta \neq \alpha$"}`)).toEqual({ a: String.raw`$\frac{1}{2} \times \theta \neq \alpha$` });
    expect(readLooseJson(String.raw`{"a":"$\\frac{1}{2} \\times x$"}`)).toEqual({ a: String.raw`$\frac{1}{2} \times x$` });
    expect(readLooseJson(String.raw`{"a":"$\nu \ne 5$"}`)).toEqual({ a: String.raw`$\nu \ne 5$` });
  });

  it('keeps real escapes: line breaks in code, tabs and \\u characters', () => {
    expect(readLooseJson(String.raw`{"a":"x = 0\ni = 1\nmid = 2\n\treturn \"x\" \u00e9"}`)).toEqual({ a: 'x = 0\ni = 1\nmid = 2\n\treturn "x" é' });
  });

  it('puts up with trailing commas, real line breaks, curly quotes and words around it', () => {
    expect(readLooseJson('{"a":[1,2,],}')).toEqual({ a: [1, 2] });
    expect(readLooseJson('{"a":"one\ntwo"}')).toEqual({ a: 'one\ntwo' });
    expect(readLooseJson('{“a”:“b”}')).toEqual({ a: 'b' });
    expect(readLooseJson('Options [A] to [D]:\n```json\n{"a":1}\n```\nDone {ok}.')).toEqual({ a: 1 });
    expect(readLooseJson('nothing here')).toBeNull();
  });
});
