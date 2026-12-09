import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ModelRequest } from '../src/ai/model.ts';
import { updateTab } from '../src/mcp/tabs.ts';
import { cheapestWith, lockedMessage } from '../src/plans/features.ts';
import { addSubscription, currentPlan, endSubscription, publishPlanVersion } from '../src/plans/service.ts';
import { createTestServer, flatPricing } from './helpers.ts';
import { callTool, connect, registerClient, useServer } from './mcp-client.ts';

// The plan features that are checked (src/plans/features.ts): below a plan with them there is no new
// learning path and no question newly put in Memories. What the student already has keeps working.

const ROADMAP_ANSWER = JSON.stringify({
  title: 'Python basics',
  summary: 'Variables, then loops.',
  language: 'python',
  stages: [{ title: 'S', modules: [{ title: 'M', topics: [{ key: 'a', title: 'Variables', prerequisites: [], minutes: 60, objectives: ['Do it'], activities: ['Practise it'] }] }] }],
});

let server: Awaited<ReturnType<typeof createTestServer>>;
const asked: ModelRequest[] = [];
beforeAll(async () => {
  server = await createTestServer(
    { OPENROUTER_API_KEY: 'test-key', AI_MODEL: 'smart-model', AI_FAST_MODEL: 'fast-model', MCP_WRITES_PER_MINUTE: '1000', MCP_PER_MINUTE: '1000' },
    {
      // Each request costs 1 AI credit, so a charge shows.
      credits: flatPricing(1),
      aiModel: async (request) => {
        asked.push(request);
        return ROADMAP_ANSWER;
      },
    },
  );
  useServer(server);
});
afterAll(() => server.close());

let n = 0;
/** A student on `plan` (Free: no subscription), with an AI app connected; `end` takes them back to Free. */
async function student(plan: 'free' | 'starter' | 'plus' = 'free') {
  const { cookie, user } = await server.signUp(`features-${++n}@example.com`);
  const given = plan === 'free' ? null : await addSubscription(server.db, { userId: user.id, plan, source: 'grant', startsAt: new Date(Date.now() - 60_000), endsAt: null });
  const token = await connect(cookie, await registerClient('Claude'));
  return { cookie, userId: user.id, token, end: () => endSubscription(server.db, given!.id) };
}

const usedToday = async (cookie: string) =>
  ((await (await server.request('/api/ai', { headers: { Cookie: cookie } })).json()) as { usage: { used: number } }).usage.used;

describe('learning paths', () => {
  const INPUT = { goal: 'Learn Python', level: 'beginner', target: 'intermediate', weeks: 4, minutesPerWeek: 120 };
  const planPath = (cookie: string) =>
    server.request('/api/ai/path_plan', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify(INPUT) });

  it('plans a new path only on a plan with learning paths, asking and charging nothing otherwise', async () => {
    for (const [plan, name] of [['free', 'Free'], ['starter', 'Starter']] as const) {
      const { cookie } = await student(plan);
      const before = asked.length;
      const res = await planPath(cookie);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: `Making a new learning path needs Plus or higher; this account is on ${name}. The learning paths it already has keep working.`,
        code: 'feature_locked',
        feature: 'learning_paths',
      });
      expect(asked.length).toBe(before);
      expect(await usedToday(cookie)).toBe(0);
    }

    const { cookie } = await student('plus');
    const res = await planPath(cookie);
    expect(res.status).toBe(200);
    expect(await usedToday(cookie)).toBe(1);
  });

  it("refuses an AI app a new path below Plus, but the paths a student has keep working when their plan ends", async () => {
    const roadmap = {
      title: 'Python basics',
      stages: [
        {
          title: 'Basics',
          milestone: 'Can write a small script',
          modules: [
            {
              title: 'Start',
              topics: [
                { key: 't1', title: 'Variables', minutes: 60, objectives: ['Use variables'], material: ['Variables'], activities: ['Practise'] },
                { key: 'p1', kind: 'project', title: 'Tiny script', minutes: 60, prerequisites: ['t1'], objectives: ['Build it'], activities: ['Build it'] },
              ],
            },
          ],
        },
      ],
    };
    const free = await student('free');
    const refused = await callTool(free.token, 'generate_learning_path', { goal: 'Learn Python', time_zone: 'Asia/Kolkata', roadmap });
    expect(refused.isError).toBe(true);
    expect(refused.text).toBe(
      "Making a new learning path needs Plus or higher; this account is on Free. The learning paths it already has keep working. Tell the student; don't draft or save the path.",
    );

    // Made on Plus, then the plan ends: the path stays and can still be planned and read.
    const s = await student('plus');
    const draft = await callTool(s.token, 'generate_learning_path', {
      goal: 'Learn Python',
      duration_days: 14,
      minutes_per_day: 60,
      study_days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'],
      study_times: [{ start: '18:00', end: '20:00' }],
      time_zone: 'Asia/Kolkata',
      roadmap,
    });
    expect(draft.isError, draft.text).toBe(false);
    await callTool(s.token, 'preview_learning_path', { draft_id: draft.data.draftId });

    // A second draft, to save after the plan has ended.
    const later = await callTool(s.token, 'generate_learning_path', { goal: 'Learn more Python', time_zone: 'Asia/Kolkata', roadmap });
    await callTool(s.token, 'preview_learning_path', { draft_id: later.data.draftId });

    const created = await callTool(s.token, 'create_learning_path', { draft_id: draft.data.draftId });
    expect(created.isError, created.text).toBe(false);
    const pathId = created.data.pathId as string;

    await s.end();
    const notSaved = await callTool(s.token, 'create_learning_path', { draft_id: later.data.draftId });
    expect(notSaved.isError).toBe(true);
    expect(notSaved.text).toContain('this account is on Free');

    const scheduled = await callTool(s.token, 'create_learning_schedule', { path_id: pathId });
    expect(scheduled.isError, scheduled.text).toBe(false);
    const progress = await callTool(s.token, 'get_learning_progress', { path_id: pathId });
    expect(progress.isError, progress.text).toBe(false);
  });
});

describe('Memories', () => {
  type Tab = { id: string; kind: string; inQuizzes: boolean; inMemories: boolean; questions: { id: string }[] };
  const QUESTIONS = [
    { type: 'true_false', question: 'The heart pumps blood.', is_true: true },
    { type: 'mcq', question: 'How many chambers has the heart?', options: ['Two', 'Four'], correct: 1 },
  ];
  const note = async (token: string) => (await callTool(token, 'create_note', { title: 'The heart', body: 'It pumps blood.' })).data.noteId as string;
  const tabsOf = async (token: string, noteId: string) => (await callTool(token, 'get_note', { note_id: noteId })).data.tabs as Tab[];

  it('keeps a new quiz out of Memories below Plus, and refuses to put one in', async () => {
    const { token } = await student('starter');
    const noteId = await note(token);

    const added = await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'quiz', quiz_questions: QUESTIONS });
    expect(added.isError, added.text).toBe(false);
    const [tab] = await tabsOf(token, noteId);
    expect(tab).toMatchObject({ kind: 'quiz', inQuizzes: true, inMemories: false });

    const refused = await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'quiz', title: 'Again', quiz_questions: QUESTIONS, in_memories: true });
    expect(refused.isError).toBe(true);
    expect(refused.text).toBe(
      'Putting questions in Memories needs Plus or higher; this account is on Starter. Questions already in Memories keep ' +
        'coming back for review. Leave `in_memories` out (or false), and tell the student.',
    );
    expect(await tabsOf(token, noteId)).toHaveLength(1);

    // Turning it on later is refused too; nothing about the tab changes.
    const turnOn = await callTool(token, 'update_note_tab', { tab_id: tab.id, title: 'Renamed', in_memories: true });
    expect(turnOn.isError).toBe(true);
    expect(await tabsOf(token, noteId)).toEqual([tab]);
    // Other tabs are as before: key points don't ask about Memories.
    expect((await callTool(token, 'add_note_tab', { note_id: noteId, kind: 'key_points', content: '- Pumps blood' })).isError).toBe(false);
  });

  it('keeps a quiz that was in Memories there after the plan ends, edited or not, until the student takes it out', async () => {
    const s = await student('plus');
    const noteId = await note(s.token);
    await callTool(s.token, 'add_note_tab', { note_id: noteId, kind: 'quiz', quiz_questions: QUESTIONS });
    const [tab] = await tabsOf(s.token, noteId);
    expect(tab.inMemories).toBe(true);

    await s.end();
    // New questions, and saying again that it is in Memories: both fine, it already was.
    const edited = await callTool(s.token, 'update_note_tab', {
      tab_id: tab.id,
      quiz_questions: [...tab.questions, { type: 'true_false', question: 'Veins carry blood to the heart.', is_true: true }],
    });
    expect(edited.isError, edited.text).toBe(false);
    expect((await callTool(s.token, 'update_note_tab', { tab_id: tab.id, in_memories: true })).isError).toBe(false);
    let [now] = await tabsOf(s.token, noteId);
    expect(now).toMatchObject({ inMemories: true });
    expect(now.questions).toHaveLength(3);

    // However the change is sent, the plan's rule doesn't take it out of Memories (src/mcp/tabs.ts).
    await updateTab(server.db, s.userId, tab.id, { title: 'Heart quiz' }, { allowed: false, message: 'No Memories.' });
    await updateTab(server.db, s.userId, tab.id, { quizQuestions: [{ type: 'true_false', question: 'Blood is red.', is_true: true }] }, { allowed: false, message: 'No Memories.' });
    [now] = await tabsOf(s.token, noteId);
    expect(now).toMatchObject({ title: 'Heart quiz', inMemories: true });

    // Taken out, it can't be put back below Plus.
    expect((await callTool(s.token, 'update_note_tab', { tab_id: tab.id, in_memories: false })).isError).toBe(false);
    expect((await callTool(s.token, 'update_note_tab', { tab_id: tab.id, in_memories: true })).isError).toBe(true);
    [now] = await tabsOf(s.token, noteId);
    expect(now.inMemories).toBe(false);
  });
});

describe('what the locks say', () => {
  it('names the cheapest plan with the feature, as the admin pages set it', async () => {
    const free = await currentPlan(server.db, 'free');
    expect((await cheapestWith(server.db, 'memories'))?.id).toBe('plus');
    expect((await cheapestWith(server.db, 'advanced_ai'))?.id).toBe('pro');
    expect(await lockedMessage(server.db, 'advanced_ai', free)).toBe('Advanced AI needs Pro or higher; this account is on Free.');

    // Only Pro Max has it: no "or higher".
    for (const id of ['pro'] as const) {
      const plan = await currentPlan(server.db, id);
      const { id: _id, rank: _rank, version: _v, versionId: _vid, ...terms } = plan;
      await publishPlanVersion(server.db, id, { ...terms, features: terms.features.filter((f) => f !== 'advanced_ai') }, { by: 'test', note: 'test' });
    }
    expect(await lockedMessage(server.db, 'advanced_ai', free)).toBe('Advanced AI needs Pro Max; this account is on Free.');

    // On no plan at all.
    const max = await currentPlan(server.db, 'pro_max');
    const { id: _id, rank: _rank, version: _v, versionId: _vid, ...terms } = max;
    await publishPlanVersion(server.db, 'pro_max', { ...terms, features: terms.features.filter((f) => f !== 'advanced_ai') }, { by: 'test', note: 'test' });
    expect(await cheapestWith(server.db, 'advanced_ai')).toBeNull();
    expect(await lockedMessage(server.db, 'advanced_ai', free)).toBe("Advanced AI isn't on any plan right now; this account is on Free.");
  });
});
