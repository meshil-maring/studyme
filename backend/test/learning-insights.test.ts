import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { onlyMeasured } from '../src/ai/actions.ts';
import type { ModelRequest } from '../src/ai/model.ts';
import { createTestServer } from './helpers.ts';

let answer = '';
const asked: ModelRequest[] = [];

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer(
    { OPENROUTER_API_KEY: 'test-key', AI_FAST_MODEL: 'fast-model' },
    {
      aiModel: async (request) => {
        asked.push(request);
        return answer;
      },
    },
  );
});
afterAll(() => server.close());

const STATS = {
  weak: [{ kind: 'subject', name: 'Chemistry', percent: 52, basis: '40 card reviews' }],
  thisWeek: { daysStudied: 5, minutes: 140, cardAccuracy: 74 },
  lastWeek: { daysStudied: 3, minutes: 90, cardAccuracy: 68 },
};

describe('onlyMeasured', () => {
  const allowed = new Set(['52', '40', '5', '140', '74', '3', '90', '68']);

  it('keeps sentences whose numbers are in the statistics, and small counts', () => {
    const text = 'You studied 5 days this week, up from 3. Chemistry is at 52%. Try 2 short sessions a day.';
    expect(onlyMeasured(text, allowed)).toBe(text);
  });

  it('drops sentences with made-up percentages or large numbers', () => {
    expect(onlyMeasured('Chemistry is at 52%. Your retention is 91%. You reviewed 300 cards.', allowed)).toBe('Chemistry is at 52%.');
  });

  it('drops predictions of exam results', () => {
    expect(onlyMeasured('You are on track to pass your exam. Keep revising Chemistry.', allowed)).toBe('Keep revising Chemistry.');
    expect(onlyMeasured('You will likely get a good grade.', allowed)).toBe('');
  });
});

describe('learning_insights', () => {
  const post = (cookie: string, body: unknown) =>
    server.request('/api/ai/learning_insights', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

  it('explains the measured statistics, removing anything they do not back up', async () => {
    const { cookie } = await server.signUp('insights@example.com');
    answer = JSON.stringify({
      summary: 'You studied 5 days this week, up from 3. Your accuracy rose to 74%. You will pass your exam easily.',
      suggestions: ['Revise Chemistry, which is at 52%.', 'Aim for 95% accuracy.', 'Keep studying a little every day.'],
    });
    const res = await post(cookie, { stats: STATS });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      summary: 'You studied 5 days this week, up from 3. Your accuracy rose to 74%.',
      suggestions: ['Revise Chemistry, which is at 52%.', 'Keep studying a little every day.'],
    });
    const request = asked.at(-1)!;
    expect(request.model).toBe('fast-model');
    expect(request.messages[0].content).toContain('Never predict exam results');
    expect(request.messages[1].content).toContain('"Chemistry"');
  });

  it('fails clearly when nothing the AI said is backed by the numbers', async () => {
    const { cookie } = await server.signUp('insights-bad@example.com');
    answer = JSON.stringify({ summary: 'Your retention is 99%.', suggestions: ['You will pass.'] });
    const res = await post(cookie, { stats: STATS });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toMatch(/didn't match your statistics/);
  });

  it('needs the statistics', async () => {
    const { cookie } = await server.signUp('insights-none@example.com');
    expect((await post(cookie, {})).status).toBe(400);
  });
});
