import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ModelRequest } from '../src/ai/model.ts';
import { checkPlan, PLAN_LIMITS, type CheckedPlan } from '../src/ai/path-actions.ts';
import { addSubscription } from '../src/plans/service.ts';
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

/** A student on Plus: a new path's roadmap needs a plan with learning paths (below it: test/features.test.ts). */
async function onPlus(email: string) {
  const made = await server.signUp(email);
  await addSubscription(server.db, { userId: made.user.id, plan: 'plus', source: 'grant', startsAt: new Date(Date.now() - 60_000), endsAt: null });
  return made;
}

const post = (cookie: string, body: unknown) =>
  server.request('/api/ai/path_plan', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(body) });

const topic = (key: string, title: string, prerequisites: string[] = [], extra: Record<string, unknown> = {}) => ({
  key,
  title,
  prerequisites,
  minutes: 60,
  objectives: ['Do it'],
  activities: ['Practise it'],
  ...extra,
});

const one = (topics: unknown[]) => ({ stages: [{ title: 'S', modules: [{ title: 'M', topics }] }] });
const titles = (plan: CheckedPlan) => plan.stages.flatMap((s) => s.modules.flatMap((m) => m.topics.map((t) => t.title)));
const topicsOf = (plan: CheckedPlan) => plan.stages.flatMap((s) => s.modules.flatMap((m) => m.topics));

describe('checkPlan', () => {
  it('gives fresh keys and points prerequisites at them, by key or by title', () => {
    const plan = checkPlan(one([topic('vars', 'Variables'), topic('x9', 'Loops', ['vars']), topic('f', 'Functions', ['Loops', 'variables'])]));
    expect(topicsOf(plan).map((t) => [t.key, t.prerequisites])).toEqual([
      ['t1', []],
      ['t2', ['t1']],
      ['t3', ['t2', 't1']],
    ]);
    expect(plan.fixes).toEqual({ droppedTopics: 0, droppedPrereqs: 0, reordered: 0 });
  });

  it('puts a topic after the topics it needs within its module', () => {
    const plan = checkPlan(one([topic('c', 'Classes', ['f']), topic('v', 'Variables'), topic('f', 'Functions', ['v'])]));
    expect(titles(plan)).toEqual(['Variables', 'Functions', 'Classes']);
    expect(plan.fixes.reordered).toBe(3);
    // Every prerequisite now comes earlier.
    const seen = new Set<string>();
    for (const t of topicsOf(plan)) {
      expect(t.prerequisites.every((p) => seen.has(p))).toBe(true);
      seen.add(t.key);
    }
  });

  it('breaks a loop of prerequisites instead of failing', () => {
    const plan = checkPlan(one([topic('a', 'A', ['b']), topic('b', 'B', ['a'])]));
    expect(titles(plan)).toEqual(['A', 'B']);
    expect(topicsOf(plan).map((t) => t.prerequisites)).toEqual([[], ['t1']]);
    expect(plan.fixes.droppedPrereqs).toBe(1);
  });

  it('drops prerequisites that are unknown, the topic itself, or in a later module', () => {
    const plan = checkPlan({
      stages: [
        { title: 'S1', modules: [{ title: 'M1', topics: [topic('a', 'A', ['a', 'ghost', 'later'])] }] },
        { title: 'S2', modules: [{ title: 'M2', topics: [topic('later', 'Later', ['a'])] }] },
      ],
    });
    expect(topicsOf(plan).map((t) => t.prerequisites)).toEqual([[], ['t1']]);
    expect(plan.fixes.droppedPrereqs).toBe(3);
  });

  it('tidies values and leaves out repeated, nameless and empty parts', () => {
    const plan = checkPlan({
      title: '  Python  ',
      language: 'Python',
      stages: [
        { title: '', modules: [{ title: 'M', topics: [topic('a', 'Intro', [], { minutes: 2, difficulty: 'insane', kind: 'project' }), topic('b', 'intro!'), { title: '' }] }] },
        { title: 'Empty', modules: [{ title: 'Nothing', topics: [] }] },
        'not a stage',
      ],
    });
    expect(plan.title).toBe('Python');
    expect(plan.language).toBe('python');
    expect(plan.stages).toHaveLength(1);
    expect(plan.stages[0].title).toBe('Stage 1');
    expect(topicsOf(plan)).toEqual([expect.objectContaining({ title: 'Intro', minutes: PLAN_LIMITS.minMinutes, difficulty: 'medium', kind: 'project' })]);
    expect(plan.fixes.droppedTopics).toBe(2);
    expect(checkPlan({ ...one([topic('a', 'A')]), language: null }).language).toBeNull();
  });

  it('keeps a runaway plan within the limits', () => {
    const many = Array.from({ length: 20 }, (_, i) => topic(`k${i}`, `Topic ${i}`));
    const plan = checkPlan({ stages: Array.from({ length: 12 }, (_, s) => ({ title: `S${s}`, modules: Array.from({ length: 10 }, (_, m) => ({ title: `M${m}`, topics: many.map((t) => ({ ...t, title: `${t.title} ${s}.${m}` })) })) })) });
    expect(plan.stages.length).toBeLessThanOrEqual(PLAN_LIMITS.stages);
    expect(topicsOf(plan)).toHaveLength(PLAN_LIMITS.topics);
    expect(plan.stages[0].modules[0].topics).toHaveLength(PLAN_LIMITS.topicsPerModule);
  });

  it('fails clearly when there is nothing to learn in it', () => {
    expect(() => checkPlan({ stages: [{ title: 'S', modules: [] }] })).toThrow(/usable roadmap/);
    expect(() => checkPlan('nope')).toThrow(/usable roadmap/);
  });
});

describe('path_plan action', () => {
  const INPUT = { goal: 'Learn Python for data analysis', level: 'beginner', target: 'intermediate', weeks: 8, minutesPerWeek: 180 };

  it('sends the goal, level and time budget, and returns a checked plan with totals', async () => {
    const { cookie } = await onPlus('plan@example.com');
    answer = JSON.stringify({
      title: 'Python for data',
      summary: 'You will analyse data with pandas.',
      language: 'python',
      stages: [{ title: 'Basics', milestone: 'Write a script', modules: [{ title: 'Syntax', topics: [topic('b', 'Loops', ['a']), topic('a', 'Variables'), topic('p', 'Mini calculator', ['a', 'b'], { kind: 'project', minutes: 90 })] }] }],
    });
    const res = await post(cookie, { ...INPUT, syllabus: 'Week 1: variables. Week 2: loops.' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { plan: CheckedPlan; totals: { topics: number; minutes: number }; usage: { used: number } };
    expect(titles(body.plan)).toEqual(['Variables', 'Loops', 'Mini calculator']);
    expect(body.plan.stages[0].milestone).toBe('Write a script');
    expect(body.totals).toEqual({ topics: 3, minutes: 210 });
    // A whole roadmap is one request, at one price.
    expect(body.usage).toMatchObject({ used: 1, cost: 1 });

    const request = asked.at(-1)!;
    expect(request.model).toBe('smart-model');
    expect(request.json).toBe(true);
    expect(request.messages[0].content).toContain('24 hours in all (8 weeks at 3 hours a week)');
    expect(request.messages[0].content).toContain('a beginner student');
    expect(request.messages[1].content).toContain('Learn Python for data analysis');
    expect(request.messages[1].content).toContain('Week 1: variables');
  });

  it('lets the AI choose the length when the student gives none', async () => {
    const { cookie } = await onPlus('plan-open@example.com');
    answer = JSON.stringify(one([topic('a', 'A')]));
    const { weeks: _weeks, ...open } = INPUT;
    expect((await post(cookie, open)).status).toBe(200);
    expect(asked.at(-1)!.messages[0].content).toContain('Choose a realistic length');
  });

  it('gives the request back when the answer is garbled', async () => {
    const { cookie } = await onPlus('plan-bad@example.com');
    answer = 'Sure! Here is a plan: step 1, learn.';
    const res = await post(cookie, INPUT);
    expect(res.status).toBe(502);
    const status = await server.request('/api/ai', { headers: { Cookie: cookie } });
    expect(((await status.json()) as { usage: { used: number } }).usage.used).toBe(0);
  });

  it('checks the input', async () => {
    const { cookie } = await server.signUp('plan-input@example.com');
    expect((await post(cookie, { ...INPUT, goal: '' })).status).toBe(400);
    expect((await post(cookie, { ...INPUT, minutesPerWeek: 5 })).status).toBe(400);
    expect((await post(cookie, { ...INPUT, level: 'guru' })).status).toBe(400);
  });

  it('needs a signed-in student', async () => {
    const res = await server.request('/api/ai/path_plan', { method: 'POST', body: JSON.stringify(INPUT) });
    expect(res.status).toBe(401);
  });
});
