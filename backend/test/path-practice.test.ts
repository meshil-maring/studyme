import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ModelRequest } from '../src/ai/model.ts';
import { checkExercises, checkLesson, MAX_SNIPPET_LINES, withoutSolutions } from '../src/ai/path-actions.ts';
import { createTestServer, flatPricing } from './helpers.ts';

let answer = '';
const asked: ModelRequest[] = [];

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer(
    { OPENROUTER_API_KEY: 'test-key', AI_MODEL: 'smart-model', AI_FAST_MODEL: 'fast-model' },
    {
      // Each request costs 1 AI credit, so a refund shows.
      credits: flatPricing(1),
      aiModel: async (request) => {
        asked.push(request);
        return answer;
      },
    },
  );
});
afterAll(() => server.close());

const post = (cookie: string, action: string, body: unknown) =>
  server.request(`/api/ai/${action}`, { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

const LESSON = [
  '# Loops in Python',
  '## In simple words',
  'A loop repeats steps so you do not have to write them again and again.',
  '## In detail',
  'A `for` loop goes through each item of a sequence; a `while` loop repeats while a condition holds. '.repeat(3),
  '## Examples',
  '```python\nfor n in range(3):\n    print(n)\n```\nPrints 0, 1 and 2.',
  '## Where it is used',
  'Processing every row of a file.',
  '## Key concepts',
  '- **Iteration**: one pass through the loop.',
  '## Key points',
  '- `for` walks through a sequence',
  '- `while` repeats while a condition is true',
  '1. `break` leaves the loop',
  '## Related topics',
  '- Lists',
].join('\n');

const PATH = { title: 'Python', goal: 'Learn Python', level: 'beginner' };
const TOPIC = { title: 'Loops', description: 'for and while', objectives: ['Write a for loop'] };

describe('checkLesson', () => {
  it('keeps the lesson without its title, and takes its key points apart', () => {
    const { body, keyPoints } = checkLesson(LESSON);
    expect(body.startsWith('## In simple words')).toBe(true);
    expect(keyPoints).toEqual(['`for` walks through a sequence', '`while` repeats while a condition is true', '`break` leaves the loop']);
  });

  it('refuses a lesson missing a section it needs', () => {
    expect(() => checkLesson(LESSON.replace('## Examples', '## Samples'))).toThrow(/incomplete lesson/);
    expect(() => checkLesson(LESSON.replace(/## Key points[\s\S]*?## Related/, '## Related'))).toThrow(/incomplete lesson/);
  });
});

const coding = (extra: Record<string, unknown> = {}) => ({
  kind: 'coding',
  title: 'Sum of evens',
  prompt: 'Write sum_evens(nums) that returns the sum of the even numbers.',
  language: 'Python',
  entry: 'sum_evens',
  starterCode: 'def sum_evens(nums):\n    pass',
  tests: [
    { input: 'sum_evens([1, 2, 3, 4])', expected: '6', visible: true },
    { input: 'sum_evens([])', expected: '0', visible: true, label: 'empty list' },
    { input: 'sum_evens([-2, 5])', expected: -2, visible: false },
    { input: 'other([1])', expected: '1', visible: false },
    { input: 'sum_evens([2])', expected: 'not json', visible: false },
  ],
  solution: 'def sum_evens(nums):\n    return sum(n for n in nums if n % 2 == 0)',
  hints: ['Check each number with %'],
  ...extra,
});

describe('checkExercises', () => {
  const noShuffle = () => 0.999;

  it('keeps a well-made coding exercise, dropping tests that are broken or call something else', () => {
    const { exercises, dropped } = checkExercises([coding()], ['coding'], 'python', 'easy', noShuffle);
    expect(dropped).toBe(0);
    expect(exercises[0]).toMatchObject({ kind: 'coding', language: 'python', difficulty: 'easy', spec: { entry: 'sum_evens' } });
    expect(exercises[0].spec.tests).toEqual([
      { visible: true, input: 'sum_evens([1, 2, 3, 4])', expected: '6' },
      { visible: true, input: 'sum_evens([])', expected: '0', label: 'empty list' },
      { visible: false, input: 'sum_evens([-2, 5])', expected: '-2' },
    ]);
  });

  it('always leaves at least one test to see and one hidden', () => {
    const allVisible = coding({ tests: [1, 2, 3, 4].map((n) => ({ input: `sum_evens([${n}])`, expected: '0', visible: true })) });
    const noneVisible = coding({ tests: [1, 2, 3].map((n) => ({ input: `sum_evens([${n}])`, expected: '0' })) });
    const [a, b] = checkExercises([allVisible, { ...noneVisible, title: 'Other' }], ['coding'], 'python', 'easy').exercises;
    expect(a.spec.tests!.map((t) => t.visible)).toEqual([true, true, false, false]);
    expect(b.spec.tests!.map((t) => t.visible)).toEqual([true, false, false]);
  });

  it('drops coding exercises that give the answer away, are in another language, or have too few tests', () => {
    const solution = coding().solution;
    const { exercises, dropped } = checkExercises(
      [
        coding({ title: 'A', starterCode: solution }),
        coding({ title: 'B', prompt: `Copy this: ${solution}` }),
        coding({ title: 'C', language: 'java' }),
        coding({ title: 'D', tests: coding().tests.slice(0, 2) }),
        coding({ title: 'E', entry: 'sum evens' }),
        coding({ title: 'F', solution: '' }),
      ],
      ['coding'],
      'python',
      'medium',
    );
    expect(exercises).toEqual([]);
    expect(dropped).toBe(6);
  });

  it('checks multiple choice and rubric-marked exercises, and keeps only the kinds asked for', () => {
    const { exercises, dropped } = checkExercises(
      [
        { kind: 'mcq', title: 'Q1', prompt: 'Which loops forever?', options: ['while True', 'for x in []', 'range(0)', 'pass'], answer: 0 },
        { kind: 'mcq', title: 'Q2', prompt: '?', options: ['a', 'A', 'b', 'c'], answer: 0 },
        { kind: 'mini_project', title: 'Guessing game', prompt: 'Build it', rubric: ['Loops until right', 'Counts guesses'], hints: ['Start with input'] },
        { kind: 'project', title: 'One point', prompt: 'Build', rubric: ['Only one'] },
        { kind: 'problem', title: 'Not asked', prompt: 'x', rubric: ['a', 'b'] },
        { kind: 'mcq', title: 'q1', prompt: 'repeat title', options: ['1', '2', '3', '4'], answer: 1 },
      ],
      ['mcq', 'mini_project', 'project'],
      null,
      'medium',
      noShuffle,
    );
    expect(exercises.map((e) => e.title)).toEqual(['Q1', 'Guessing game']);
    expect(exercises[0].spec).toMatchObject({ options: ['while True', 'for x in []', 'range(0)', 'pass'], answer: 0 });
    expect(dropped).toBe(4);
  });
});

describe('withoutSolutions', () => {
  it('keeps a short snippet but removes a block long enough to be the answer', () => {
    const short = '```python\nx = 1\n```';
    const long = `\`\`\`python\n${Array.from({ length: MAX_SNIPPET_LINES + 1 }, (_, i) => `line${i} = ${i}`).join('\n')}\n\`\`\``;
    expect(withoutSolutions(`Try this: ${short}`)).toContain('x = 1');
    expect(withoutSolutions(`Answer: ${long}`)).not.toContain('line0');
    expect(withoutSolutions(`Answer: ${long}`)).toContain('left out');
  });
});

describe('path_lesson action', () => {
  it('asks for the fixed sections and code in the path language, and returns the checked lesson', async () => {
    const { cookie } = await server.signUp('lesson@example.com');
    answer = LESSON;
    const res = await post(cookie, 'path_lesson', { path: PATH, topic: TOPIC, prerequisites: ['Variables'], language: 'Python', depth: 'simpler' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { body: string; keyPoints: string[] };
    expect(body.keyPoints).toHaveLength(3);
    const request = asked.at(-1)!;
    expect(request.model).toBe('smart-model');
    expect(request.messages[0].content).toContain('## In simple words');
    expect(request.messages[0].content).toContain('```python');
    expect(request.messages[0].content).toContain('simpler words');
    expect(request.messages[1].content).toContain('Already learned: Variables');
  });

  it('fails clearly on an incomplete lesson and gives the request back', async () => {
    const { cookie } = await server.signUp('lesson-bad@example.com');
    answer = 'Loops repeat things.';
    const res = await post(cookie, 'path_lesson', { path: PATH, topic: TOPIC });
    expect(res.status).toBe(502);
    const status = await server.request('/api/ai', { headers: { Cookie: cookie } });
    expect(((await status.json()) as { usage: { used: number } }).usage.used).toBe(0);
  });
});

describe('path_exercises action', () => {
  it('asks for the kinds, aims at weak spots, and returns checked exercises', async () => {
    const { cookie } = await server.signUp('ex@example.com');
    answer = JSON.stringify({ exercises: [coding(), coding({ title: 'Bad', tests: [] })] });
    const res = await post(cookie, 'path_exercises', {
      path: PATH,
      topic: TOPIC,
      language: 'python',
      kinds: ['coding'],
      count: 2,
      focus: 'Forgets the empty list',
      avoid: ['Sum of odds'],
      lesson: 'Loops repeat.',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { exercises: { title: string }[]; dropped: number };
    expect(body.exercises.map((e) => e.title)).toEqual(['Sum of evens']);
    expect(body.dropped).toBe(1);
    const request = asked.at(-1)!;
    expect(request.messages[0].content).toContain('"kind":"coding"');
    expect(request.messages[0].content).not.toContain('"kind":"mcq"');
    expect(request.messages[1].content).toContain('Forgets the empty list');
    expect(request.messages[1].content).toContain('Sum of odds');
  });

  it('needs at least one kind', async () => {
    const { cookie } = await server.signUp('ex-none@example.com');
    expect((await post(cookie, 'path_exercises', { path: PATH, topic: TOPIC, kinds: [] })).status).toBe(400);
  });
});

describe('path_code_review action', () => {
  it('states the real test results, and strips a full solution from the feedback', async () => {
    const { cookie } = await server.signUp('review@example.com');
    const long = `\`\`\`python\n${Array.from({ length: 8 }, (_, i) => `x${i} = ${i}`).join('\n')}\n\`\`\``;
    answer = JSON.stringify({ summary: `Close! Here is the fix: ${long}`, issues: [{ line: 2, problem: 'Adds odd numbers', why: 'The test is reversed' }], improvements: ['Name the loop variable'] });
    const res = await post(cookie, 'path_code_review', {
      exercise: { title: 'Sum of evens', prompt: 'Write sum_evens', language: 'python' },
      code: 'def sum_evens(nums):\n    return sum(n for n in nums if n % 2)',
      run: { ran: true, testsRun: 3, testsPassed: 1, failures: [{ label: 'empty list', expected: '0', got: '1' }] },
      attempt: 3,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { summary: string; issues: { line: number | null }[] };
    expect(body.summary).not.toContain('x7 = 7');
    expect(body.issues[0].line).toBe(2);
    const request = asked.at(-1)!;
    expect(request.messages[0].content).toContain('1 of 3 tests passed');
    expect(request.messages[0].content).toContain('NEVER write the corrected solution');
    expect(request.messages[0].content).toContain('be more direct');
    expect(request.messages[1].content).toContain('empty list: expected 0, got 1');
  });

  it('says so when the code could not be run', async () => {
    const { cookie } = await server.signUp('review-java@example.com');
    answer = JSON.stringify({ summary: 'Read through: looks right.', issues: [], improvements: [] });
    await post(cookie, 'path_code_review', {
      exercise: { title: 'X', prompt: 'Write X', language: 'java' },
      code: 'class X {}',
      run: { ran: false },
    });
    expect(asked.at(-1)!.messages[0].content).toContain('was NOT run');
  });
});

describe('path_review_answer action', () => {
  it('works the score out from the rubric points the AI says are met', async () => {
    const { cookie } = await server.signUp('answer@example.com');
    answer = JSON.stringify({ met: [true, false, true, 'yes'], feedback: 'Good start.', improvements: ['Explain the base case'] });
    const res = await post(cookie, 'path_review_answer', {
      exercise: { kind: 'problem', title: 'Recursion', prompt: 'Explain recursion', rubric: ['Defines it', 'Base case', 'Example', 'Stack'] },
      answer: 'A function calling itself, like factorial.',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ met: [true, false, true, false], score: 0.5, passed: false, feedback: 'Good start.' });
  });
});

describe('chat with a learning path', () => {
  it('gives the assistant where the student is, as information only', async () => {
    const { cookie } = await server.signUp('journey@example.com');
    answer = JSON.stringify({ answer: 'A loop repeats steps.', sources: [], basis: 'general' });
    const journey = 'Learning path: Python. Current topic: Loops. Needs work: Loops (best quiz 50%, target 80%).';
    const res = await post(cookie, 'chat', { messages: [{ role: 'user', content: 'Explain loops' }], journey });
    expect(res.status).toBe(200);
    const system = asked.at(-1)!.messages[0].content;
    expect(system).toContain(`<journey>\n${journey}\n</journey>`);
    expect(system).toContain('never invent progress');

    await post(cookie, 'chat', { messages: [{ role: 'user', content: 'Explain loops' }] });
    expect(asked.at(-1)!.messages[0].content).not.toContain('<journey>');
  });

  it('refuses an oversized journey', async () => {
    const { cookie } = await server.signUp('journey-big@example.com');
    expect((await post(cookie, 'chat', { messages: [{ role: 'user', content: 'Hi' }], journey: 'x'.repeat(7000) })).status).toBe(400);
  });
});

describe('path_insights action', () => {
  const snapshot = { completion: { done: 3, total: 8, percent: 38 }, mastery: { mastered: 1, percent: 13 }, topics: [{ name: 'Loops', level: 'struggling', bestQuiz: 55 }] };

  it('explains the measured snapshot and drops anything it does not back up', async () => {
    const { cookie } = await server.signUp('path-insights@example.com');
    answer = JSON.stringify({
      summary: 'You have finished 3 of 8 topics. Your Loops quiz is at 55%. You are 92% likely to pass the exam.',
      suggestions: ['Practise Loops before moving on.', 'You will score 75% next time.'],
    });
    const res = await post(cookie, 'path_insights', { snapshot });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { summary: string; suggestions: string[] };
    expect(body.summary).toContain('3 of 8');
    expect(body.summary).toContain('55%');
    expect(body.summary).not.toContain('92%');
    expect(body.suggestions).toEqual(['Practise Loops before moving on.']);
    expect(asked.at(-1)!.model).toBe('fast-model');
  });

  it('fails clearly when nothing is backed by the numbers', async () => {
    const { cookie } = await server.signUp('path-insights-bad@example.com');
    answer = JSON.stringify({ summary: 'You are at 99%.', suggestions: ['Aim for 97%.'] });
    expect((await post(cookie, 'path_insights', { snapshot })).status).toBe(502);
  });
});
