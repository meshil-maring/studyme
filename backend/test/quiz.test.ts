import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkQuestions } from '../src/ai/actions.ts';
import type { ModelRequest } from '../src/ai/model.ts';
import { createTestServer } from './helpers.ts';

let answer = '';
const asked: ModelRequest[] = [];

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer(
    { OPENROUTER_API_KEY: 'test-key', AI_MODEL: 'smart-model', AI_FAST_MODEL: 'fast-model' },
    {
      aiModel: async (request) => {
        asked.push(request);
        return answer;
      },
    },
  );
});
afterAll(() => server.close());

const post = (cookie: string, body: unknown) =>
  server.request('/api/ai/quiz', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

const MATERIAL = { title: 'Speedup', body: 'Speedup S(p) = T(1) / T(p). Efficiency E(p) = S(p) / p.' };
const noShuffle = () => 0.999;

describe('checkQuestions', () => {
  it('keeps well-formed questions of each kind', () => {
    const { questions, dropped } = checkQuestions(
      [
        { type: 'mcq', question: 'Speedup is?', options: ['T1/Tp', 'Tp/T1', 'p', '1'], answer: 0, explanation: 'Definition.' },
        { type: 'true_false', question: 'Efficiency can exceed speedup.', answer: 'false' },
        { type: 'fill_blank', question: 'Efficiency is speedup divided by _____.', answer: 'p', accept: ['P', 'processors'] },
        { type: 'short_answer', question: 'Define speedup.', answer: 'T1 over Tp.', keyPoints: ['ratio'] },
      ],
      ['mcq', 'true_false', 'fill_blank', 'short_answer'],
      noShuffle,
    );
    expect(dropped).toBe(0);
    expect(questions).toEqual([
      { id: 'q1', type: 'mcq', question: 'Speedup is?', options: ['T1/Tp', 'Tp/T1', 'p', '1'], answer: 0, explanation: 'Definition.' },
      { id: 'q2', type: 'true_false', question: 'Efficiency can exceed speedup.', answer: false, explanation: '' },
      // "P" is the same answer, so only "processors" is kept as another accepted one.
      { id: 'q3', type: 'fill_blank', question: 'Efficiency is speedup divided by ____.', answer: 'p', accept: ['processors'], explanation: '' },
      { id: 'q4', type: 'short_answer', question: 'Define speedup.', answer: 'T1 over Tp.', keyPoints: ['ratio'], explanation: '' },
    ]);
  });

  it('drops ambiguous or broken questions, repeats and kinds not asked for', () => {
    const { questions, dropped } = checkQuestions(
      [
        { type: 'mcq', question: 'Two same options?', options: ['A', 'a', 'B', 'C'], answer: 0 },
        { type: 'mcq', question: 'Three options?', options: ['A', 'B', 'C'], answer: 0 },
        { type: 'mcq', question: 'Answer out of range?', options: ['A', 'B', 'C', 'D'], answer: 4 },
        { type: 'true_false', question: 'Maybe?', answer: 'sometimes' },
        { type: 'fill_blank', question: 'No blank here.', answer: 'x' },
        { type: 'fill_blank', question: 'Two ____ blanks ____.', answer: 'x' },
        { type: 'fill_blank', question: 'Speedup is the ____ of speedup.', answer: 'speedup' },
        { type: 'short_answer', question: 'No model answer?', answer: '' },
        { type: 'mcq', question: 'Good one?', options: ['A', 'B', 'C', 'D'], answer: 1 },
        { type: 'mcq', question: 'good ONE', options: ['A', 'B', 'C', 'D'], answer: 1 },
        { type: 'long_answer', question: 'Not asked for', answer: 'x' },
      ],
      ['mcq', 'true_false', 'fill_blank', 'short_answer'],
      noShuffle,
    );
    expect(questions.map((q) => q.question)).toEqual(['Good one?']);
    expect(dropped).toBe(10);
  });

  it('shuffles the options, keeping the right answer right', () => {
    const answers = new Set<number>();
    for (let i = 0; i < 40; i++) {
      const [q] = checkQuestions([{ type: 'mcq', question: 'Q', options: ['right', 'w1', 'w2', 'w3'], answer: 0 }], ['mcq']).questions;
      if (q.type !== 'mcq') throw new Error('expected mcq');
      expect(q.options[q.answer]).toBe('right');
      answers.add(q.answer);
    }
    expect(answers.size).toBeGreaterThan(1);
  });
});

describe('quiz action', () => {
  it('asks for the chosen kinds, count and difficulty, and returns checked questions', async () => {
    const { cookie } = await server.signUp('quiz@example.com');
    answer = JSON.stringify({
      questions: [
        { type: 'true_false', question: 'Speedup is T1 over Tp.', answer: true, explanation: 'Its definition.' },
        { type: 'true_false', question: 'Speedup is T1 over Tp.', answer: true },
        { type: 'mcq', question: 'Bad', options: ['a'], answer: 0 },
      ],
    });
    const res = await post(cookie, { ...MATERIAL, types: ['true_false', 'mcq'], count: 5, difficulty: 'hard', source: 'folder' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      questions: [{ id: 'q1', type: 'true_false', question: 'Speedup is T1 over Tp.', answer: true, explanation: 'Its definition.' }],
      dropped: 2,
    });
    const request = asked.at(-1)!;
    expect(request.model).toBe('smart-model');
    expect(request.messages[0].content).toContain('Write 5 questions');
    expect(request.messages[0].content).toContain('Hard:');
    expect(request.messages[0].content).toContain('"true_false"');
    expect(request.messages[0].content).not.toContain('"fill_blank"');
    expect(request.messages[1].content).toContain('several notes');
  });

  it('fails clearly when no question passes the checks', async () => {
    const { cookie } = await server.signUp('quiz-none@example.com');
    answer = JSON.stringify({ questions: [{ type: 'mcq', question: 'Bad', options: ['a', 'a', 'b', 'c'], answer: 0 }] });
    const res = await post(cookie, { ...MATERIAL, types: ['mcq'] });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toMatch(/passed the checks/);
  });

  it('needs at least one kind of question and a sensible count', async () => {
    const { cookie } = await server.signUp('quiz-bad@example.com');
    const noTypes = await post(cookie, { ...MATERIAL, types: [] });
    expect(noTypes.status).toBe(400);
    expect(((await noTypes.json()) as { error: string }).error).toMatch(/at least one kind/);
    expect((await post(cookie, { ...MATERIAL, types: ['mcq'], count: 100 })).status).toBe(400);
    expect((await post(cookie, { ...MATERIAL, types: ['essay'] })).status).toBe(400);
  });
});
