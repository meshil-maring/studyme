import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { sql } from 'drizzle-orm';

import { localNow } from '../src/paths/dates.ts';
import { inTransaction, writeRows } from '../src/paths/store.ts';
import { addSubscription } from '../src/plans/service.ts';
import type { Change, SyncResponse } from '../src/sync/sync.ts';
import { createTestServer } from './helpers.ts';
import { callTool, connect, mcp, registerClient, useServer } from './mcp-client.ts';

// The ChatGPT learning path workflow, end to end against the real server and database:
// connect → preferences → generate (draft) → preview → approve → create → schedule → exercises →
// progress → update, and what a student's device then receives through sync.

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  server = await createTestServer({ MCP_WRITES_PER_MINUTE: '1000', MCP_PER_MINUTE: '1000' });
  useServer(server);
});
afterAll(() => server.close());

/**
 * The student's time zone. Planning a calendar again keeps a session that is under way or already over
 * (src/paths/calendar.ts), so one starting or ending while these tests run would change their counts.
 * The study times below are 07:00–08:00 and 18:00–20:30, so this is the first zone where it isn't within
 * an hour of them now. India and London are never both that close, summer time or not.
 */
const nearStudyTime = (minute: number) => (minute >= 6 * 60 && minute < 8 * 60) || (minute >= 17 * 60 && minute < 20 * 60 + 30);
const TZ = ['Asia/Kolkata', 'Europe/London'].find((zone) => !nearStudyTime(localNow(zone).minute)) ?? 'Asia/Kolkata';

async function sync(cookie: string, changes: Change[] = []) {
  const res = await server.request('/api/sync', { method: 'POST', headers: { Cookie: cookie }, body: JSON.stringify({ cursor: 0, changes }) });
  expect(res.status).toBe(200);
  const body = (await res.json()) as SyncResponse;
  return (table: string) => body.changes.filter((c) => c.table === table && !c.data.deleted_at).map((c) => c.data as Record<string, unknown> & { id: string });
}

/** A student on Plus: making a new path needs a plan with learning paths (below it: test/features.test.ts). */
async function student(email: string) {
  const { cookie, user } = await server.signUp(email);
  await addSubscription(server.db, { userId: user.id, plan: 'plus', source: 'grant', startsAt: new Date(Date.now() - 60_000), endsAt: null });
  const clientId = await registerClient('ChatGPT');
  const token = await connect(cookie, clientId);
  return { cookie, user, clientId, token };
}

const t = (key: string, title: string, minutes: number, prerequisites: string[] = [], kind: 'topic' | 'project' = 'topic') => ({
  key,
  kind,
  title,
  description: `About ${title}.`,
  objectives: [`Use ${title.toLowerCase()}`],
  prerequisites,
  minutes,
  difficulty: 'easy',
  material: [`${title} basics`],
  activities: [`Practise ${title.toLowerCase()}`],
});

const ROADMAP = {
  title: 'Python for Backend Development',
  summary: 'From zero to a small web API.',
  programming_language: 'python',
  stages: [
    {
      title: 'Foundations',
      milestone: 'Can write a script that reads a file and counts words',
      modules: [
        { title: 'Python basics', topics: [t('t1', 'Variables and types', 90), t('t2', 'Control flow', 120, ['t1']), t('p1', 'Number guessing game', 120, ['t2'], 'project')] },
        { title: 'Functions', topics: [t('t3', 'Defining functions', 120, ['t2']), t('t4', 'Modules and imports', 90, ['t3']), t('p2', 'Word counter', 150, ['t4'], 'project')] },
      ],
    },
    {
      title: 'Backend',
      milestone: 'Can build and run a small REST API',
      modules: [{ title: 'HTTP and APIs', topics: [t('t5', 'HTTP basics', 90, ['t4']), t('t6', 'Building an API with FastAPI', 180, ['t5']), t('p3', 'Todo API', 240, ['t6'], 'project')] }],
    },
  ],
};

const REQUEST = {
  goal: 'Learn Python for backend development',
  subject: 'Python',
  current_level: 'beginner',
  target_level: 'intermediate',
  duration_days: 90,
  minutes_per_day: 120,
  study_days: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'],
  study_times: [{ start: '18:00', end: '20:30' }],
  time_zone: TZ,
  roadmap: ROADMAP,
};

describe('MCP learning path tools: discovery', () => {
  it('lists the learning path tools with their input schemas and annotations', async () => {
    const { token } = await student('discover@example.com');
    const res = await mcp(token, 'tools/list');
    const tools = ((await res.json()) as { result: { tools: { name: string; inputSchema: { properties?: Record<string, unknown> }; annotations?: Record<string, boolean> }[] } }).result.tools;
    const byName = new Map(tools.map((x) => [x.name, x]));
    for (const name of ['get_user_learning_preferences', 'generate_learning_path', 'preview_learning_path', 'create_learning_path', 'create_learning_schedule', 'create_learning_exercises', 'get_learning_progress', 'update_learning_path']) {
      expect(byName.has(name), name).toBe(true);
    }
    expect(Object.keys(byName.get('generate_learning_path')!.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(['goal', 'roadmap', 'duration_days', 'time_zone']));
    expect(byName.get('preview_learning_path')!.annotations?.readOnlyHint).toBe(true);
    expect(byName.get('create_learning_path')!.annotations?.readOnlyHint).toBe(false);
    // No tool takes a user id: the user is the token's.
    for (const tool of tools) expect(Object.keys(tool.inputSchema.properties ?? {})).not.toContain('user_id');
  });

  it('turns away calls without a valid token', async () => {
    expect((await mcp(null, 'tools/call', { name: 'get_user_learning_preferences', arguments: {} })).status).toBe(401);
    expect((await mcp('not-a-token', 'tools/call', { name: 'get_user_learning_preferences', arguments: {} })).status).toBe(401);
  });
});

describe('MCP learning path tools: the ChatGPT workflow', () => {
  let s: Awaited<ReturnType<typeof student>>;
  let draftId: string;
  let pathId: string;
  beforeAll(async () => {
    s = await student('learner@example.com');
  });

  it('reads preferences, asking for what it does not know yet', async () => {
    const prefs = await callTool(s.token, 'get_user_learning_preferences');
    expect(prefs.data.learningPaths).toEqual([]);
    expect(prefs.data.timeZone).toBeNull();
    expect(prefs.data.askTheStudent.join(' ')).toContain('time zone');
  });

  it('checks the roadmap and keeps it as a draft, saving nothing to the account', async () => {
    const made = await callTool(s.token, 'generate_learning_path', REQUEST);
    expect(made.isError, made.text).toBe(false);
    draftId = made.data.draftId;
    expect(made.data.saved).toBe(false);
    expect(made.data.totals).toMatchObject({ stages: 2, modules: 3, topics: 6, projects: 3 });
    const rows = await sync(s.cookie);
    expect(rows('learning_paths')).toEqual([]);
    expect(rows('path_nodes')).toEqual([]);
    // The time zone is remembered.
    expect((await callTool(s.token, 'get_user_learning_preferences')).data.timeZone).toBe(TZ);
  });

  it('refuses a roadmap with nothing usable in it', async () => {
    const bad = await callTool(s.token, 'generate_learning_path', { ...REQUEST, roadmap: { title: 'X', stages: [{ title: 'S', modules: [{ title: 'M', topics: [{ key: 'a', title: ' ', minutes: 30 }] }] }] } });
    expect(bad.isError).toBe(true);
  });

  it('will not save a draft the student has not been shown', async () => {
    const early = await callTool(s.token, 'create_learning_path', { draft_id: draftId });
    expect(early.isError).toBe(true);
    expect(early.text).toContain('preview_learning_path');
    expect((await sync(s.cookie))('learning_paths')).toEqual([]);
  });

  it('previews the roadmap: duration, counts, daily schedule, projects and milestones', async () => {
    const preview = await callTool(s.token, 'preview_learning_path', { draft_id: draftId });
    expect(preview.isError, preview.text).toBe(false);
    const p = preview.data;
    expect(p.saved).toBe(false);
    expect(p.title).toBe('Python for Backend Development');
    expect(p.duration.requestedDays).toBe(90);
    expect(p.totals).toMatchObject({ modules: 3, topics: 6, projects: 3 });
    expect(p.totals.sessions).toBeGreaterThan(20);
    expect(p.dailySchedule.studyTimes).toEqual(['18:00–20:30']);
    expect(p.dailySchedule.timeZone).toBe(TZ);
    expect(p.dailySchedule.firstWeek.length).toBeGreaterThan(0);
    expect(p.projects.map((x: { title: string }) => x.title)).toEqual(['Number guessing game', 'Word counter', 'Todo API']);
    expect(p.milestones).toHaveLength(2);
    expect(p.practiceRequirements.masteryCriteria.quizPercent).toBe(80);
  });

  it('needs a new preview after the student asks for changes', async () => {
    const changed = await callTool(s.token, 'generate_learning_path', {
      ...REQUEST,
      draft_id: draftId,
      roadmap: { ...ROADMAP, title: 'Python Backend in 90 Days' },
    });
    expect(changed.data.draftId).toBe(draftId);
    expect((await callTool(s.token, 'create_learning_path', { draft_id: draftId })).isError).toBe(true);
    expect((await callTool(s.token, 'preview_learning_path', { draft_id: draftId })).data.title).toBe('Python Backend in 90 Days');
  });

  it('saves the approved roadmap with its structure and prerequisites, as the app stores it', async () => {
    const saved = await callTool(s.token, 'create_learning_path', { draft_id: draftId });
    expect(saved.isError, saved.text).toBe(false);
    pathId = saved.data.pathId;
    expect(saved.data).toMatchObject({ alreadySaved: false, status: 'draft', title: 'Python Backend in 90 Days' });
    expect(saved.data.saved).toEqual({ stages: 2, modules: 3, topics: 6, projects: 3, milestones: 2 });
    expect(saved.data.open.web).toContain(`/paths/${pathId}`);

    // What the student's device receives.
    const rows = await sync(s.cookie);
    const [path] = rows('learning_paths');
    expect(path).toMatchObject({ id: pathId, status: 'draft', level: 'beginner', target: 'intermediate', created_by: 'ChatGPT' });
    expect(JSON.parse(path.preferences as string).codeLanguage).toBe('python');
    const nodes = rows('path_nodes');
    expect(nodes).toHaveLength(2 + 3 + 9 + 2);
    const byTitle = new Map(nodes.map((n) => [n.title as string, n]));
    const control = byTitle.get('Control flow')!;
    expect(JSON.parse(control.prereq_ids as string)).toEqual([byTitle.get('Variables and types')!.id]);
    expect(byTitle.get('Control flow')!.parent_id).toBe(byTitle.get('Python basics')!.id);
    // Every row has the columns the app's table has.
    expect(Object.keys(control).sort()).toEqual(
      ['completed_at', 'created_at', 'criteria', 'deleted_at', 'description', 'details', 'difficulty', 'est_minutes', 'id', 'kind', 'note_id', 'objectives', 'origin', 'parent_id', 'path_id', 'position', 'prereq_ids', 'started_at', 'state', 'title', 'updated_at'].sort(),
    );
  });

  it('returns the same path when asked to save the same draft again', async () => {
    const again = await callTool(s.token, 'create_learning_path', { draft_id: draftId });
    expect(again.data).toMatchObject({ pathId, alreadySaved: true });
    expect((await sync(s.cookie))('learning_paths')).toHaveLength(1);
  });

  it('plans the calendar in the student\'s time zone, inside their study times, without overlaps', async () => {
    const planned = await callTool(s.token, 'create_learning_schedule', { path_id: pathId });
    expect(planned.isError, planned.text).toBe(false);
    expect(planned.data).toMatchObject({ status: 'active', timeZone: TZ, overlappingSessions: 0 });
    expect(planned.data.sessionsPlanned).toBeGreaterThan(20);
    expect(planned.data.sessionsByKind.revision.sessions).toBe(6 * 3);
    expect(planned.data.sessionsByKind.quiz.sessions).toBe(6);
    expect(planned.data.sessionsByKind.project.sessions).toBeGreaterThan(0);

    const rows = await sync(s.cookie);
    expect(rows('learning_paths')[0].status).toBe('active');
    const sessions = rows('path_sessions');
    expect(sessions).toHaveLength(planned.data.sessionsPlanned);
    const today = localNow(TZ).day;
    for (const x of sessions) {
      expect(String(x.day) >= today).toBe(true);
      expect(x.start_minute as number).toBeGreaterThanOrEqual(18 * 60);
      expect((x.start_minute as number) + (x.minutes as number)).toBeLessThanOrEqual(20 * 60 + 30);
      expect(x.status).toBe('planned');
    }
    // No two sessions on a day overlap, and each day has its break.
    const byDay = new Map<string, { s: number; e: number }[]>();
    for (const x of sessions) byDay.set(x.day as string, [...(byDay.get(x.day as string) ?? []), { s: x.start_minute as number, e: (x.start_minute as number) + (x.minutes as number) }]);
    for (const list of byDay.values()) {
      list.sort((a, b) => a.s - b.s);
      for (let i = 1; i < list.length; i++) expect(list[i].s).toBeGreaterThanOrEqual(list[i - 1].e + 10);
      expect(list.reduce((sum, x) => sum + (x.e - x.s), 0)).toBeLessThanOrEqual(120);
    }
  });

  it('can plan the calendar again without doubling sessions', async () => {
    const before = (await sync(s.cookie))('path_sessions').length;
    const again = await callTool(s.token, 'create_learning_schedule', { path_id: pathId });
    expect(again.data.plannedSessionsReplaced).toBe(before);
    expect((await sync(s.cookie))('path_sessions')).toHaveLength(before);
  });

  it('adds checked exercises to topics, leaving out broken ones and repeats', async () => {
    const progress = await callTool(s.token, 'get_learning_progress', { path_id: pathId });
    const topicId = progress.data.topics.find((x: { topic: string }) => x.topic === 'Defining functions').topicId;
    const exercises = [
      { kind: 'mcq', title: 'What def does', prompt: 'What does `def` do?', options: ['Defines a function', 'Deletes a variable', 'Imports a module', 'Ends a loop'], answer: 0, explanation: 'def starts a function.' },
      {
        kind: 'coding',
        title: 'Add two numbers',
        prompt: 'Write add(a, b) that returns their sum.',
        language: 'python',
        entry: 'add',
        starter_code: 'def add(a, b):\n    pass',
        solution: 'def add(a, b):\n    return a + b',
        tests: [{ input: 'add(1, 2)', expected: 3, visible: true }, { input: 'add(-1, 1)', expected: 0 }, { input: 'add(0, 0)', expected: 0 }, { input: 'add(10, 5)', expected: 15 }],
        hints: ['Use +'],
      },
      { kind: 'problem', title: 'Why functions', prompt: 'Explain why functions help.', solution: 'Reuse and clarity.', rubric: ['Mentions reuse', 'Mentions readability'] },
      { kind: 'mcq', title: 'Broken question', prompt: 'Only two options?', options: ['a', 'b'], answer: 0 },
    ];
    const made = await callTool(s.token, 'create_learning_exercises', { path_id: pathId, topics: [{ topic_id: topicId, exercises }] });
    expect(made.isError, made.text).toBe(false);
    expect(made.data.saved.map((x: { kind: string }) => x.kind)).toEqual(['mcq', 'coding', 'problem']);
    expect(made.data.leftOut).toHaveLength(1);
    expect(made.data.leftOut[0].reason).toContain('4 different options');

    const again = await callTool(s.token, 'create_learning_exercises', { path_id: pathId, topics: [{ topic_id: topicId, exercises: exercises.slice(0, 3) }] });
    expect(again.data.saved).toEqual([]);
    expect(again.data.alreadyThere).toHaveLength(3);

    const rows = (await sync(s.cookie))('path_exercises');
    expect(rows).toHaveLength(3);
    const coding = rows.find((r) => r.kind === 'coding')!;
    const spec = JSON.parse(coding.spec as string);
    expect(spec.tests).toHaveLength(4);
    expect(spec.verified).toBeUndefined(); // the app runs it before the student sees it
    expect(coding.node_id).toBe(topicId);
  });

  it('reports progress from what the student did on their device', async () => {
    const rows = await sync(s.cookie);
    const variables = rows('path_nodes').find((n) => n.title === 'Variables and types')!;
    const learn = rows('path_sessions').find((x) => x.node_id === variables.id && x.kind === 'learn')!;
    const at = new Date().toISOString();
    // The student finished the first topic in the app.
    await sync(s.cookie, [
      { table: 'path_nodes', id: variables.id, data: { ...variables, state: 'completed', completed_at: at, updated_at: at }, modifiedAt: at },
      { table: 'path_sessions', id: learn.id, data: { ...learn, status: 'done', seconds: 1800, done_at: at, updated_at: at }, modifiedAt: at },
    ]);
    // Time on a topic outside its sessions counts towards it, as in the app (study events, data naming the
    // path): twice its estimate makes it slow. Time in a session, or on another path, doesn't count.
    const [slow, other] = rows('path_nodes').filter((n) => n.kind === 'topic' && n.id !== variables.id);
    const twice = (n: Record<string, unknown>) => Number(n.est_minutes) * 120;
    const studied = (id: string, type: string, nodeId: string, seconds: number, tags: Record<string, unknown> = {}) => ({
      table: 'study_events' as const,
      id,
      data: { id, type, day: at.slice(0, 10), hour: 10, occurred_at: at, note_id: 'a-note', seconds, data: JSON.stringify({ pathId, nodeId, kind: 'lesson', ...tags }) },
      modifiedAt: at,
    });
    await sync(s.cookie, [
      studied('time-outside', 'reading', slow.id, twice(slow)),
      studied('time-in-session', 'session', other.id, twice(other), { sessionId: learn.id }),
      studied('time-other-path', 'reading', other.id, twice(other), { pathId: 'another-path' }),
    ]);

    const progress = await callTool(s.token, 'get_learning_progress', { path_id: pathId });
    expect(progress.isError, progress.text).toBe(false);
    const p = progress.data;
    expect(p.completion).toMatchObject({ done: 1, total: 9 });
    expect(p.completedTopics.map((x: { topic: string }) => x.topic)).toEqual(['Variables and types']);
    expect(p.studied).toMatchObject({ sessionsDone: 1, minutes: 30 });
    expect(p.upcomingSessions.length).toBeGreaterThan(0);
    expect(p.exercisePerformance.exercises).toBe(3);
    expect(p.mastery.byLevel).toBeDefined();
    expect(p.topics.find((x: { topic: string }) => x.topic === 'Variables and types').mastery).not.toBe('mastered'); // completed ≠ mastered
    type Weak = { topicId: string; signals: string[] };
    expect(Number(slow.est_minutes)).toBeGreaterThanOrEqual(10); // "slow" needs a topic of 10 minutes or more
    expect(p.weakTopics.find((w: Weak) => w.topicId === slow.id)?.signals).toContain('slow');
    expect(p.weakTopics.find((w: Weak) => w.topicId === other.id)).toBeUndefined();

    const overview = await callTool(s.token, 'get_learning_progress');
    expect(overview.data.learningPaths[0]).toMatchObject({ id: pathId, completed: 1 });
  });

  it('updates the path without removing completed progress', async () => {
    const progress = (await callTool(s.token, 'get_learning_progress', { path_id: pathId })).data;
    const rowsBefore = await sync(s.cookie);
    const module = rowsBefore('path_nodes').find((n) => n.title === 'HTTP and APIs')!;
    const done = rowsBefore('path_sessions').find((x) => x.status === 'done')!;
    const topicId = progress.topics.find((x: { topic: string }) => x.topic === 'Control flow').topicId;

    const updated = await callTool(s.token, 'update_learning_path', {
      path_id: pathId,
      goal: 'Python for backend jobs',
      study_times: [{ start: '07:00', end: '08:00' }, { start: '19:00', end: '20:30' }],
      add_topics: [{ module_id: module.id, topics: [{ key: 'n1', title: 'Databases with SQLite', minutes: 120, prerequisites: ['HTTP basics'] }] }],
      add_modules: [{ new_stage: { title: 'Going further', milestone: 'Can deploy an API' }, title: 'Deployment', topics: [{ key: 'n2', title: 'Docker basics', minutes: 90, prerequisites: ['n1'] }] }],
      lessons: [{ topic_id: topicId, body: '## In simple words\nIf and loops.\n\n## Key points\n- if chooses\n- for repeats', key_points: ['if chooses', 'for repeats'] }],
    });
    expect(updated.isError, updated.text).toBe(false);
    expect(updated.data.completedProgressKept).toBe(true);
    expect(updated.data.saved).toMatchObject({ stages: 3, modules: 4, topics: 8 });
    expect(updated.data.calendar.sessionsPlanned).toBeGreaterThan(0);

    const rows = await sync(s.cookie);
    const nodes = rows('path_nodes');
    expect(nodes.find((n) => n.title === 'Variables and types')!.state).toBe('completed');
    expect(rows('path_sessions').find((x) => x.id === done.id)!.status).toBe('done');
    const sqlite = nodes.find((n) => n.title === 'Databases with SQLite')!;
    expect(JSON.parse(sqlite.prereq_ids as string)).toEqual([nodes.find((n) => n.title === 'HTTP basics')!.id]);
    const docker = nodes.find((n) => n.title === 'Docker basics')!;
    expect(JSON.parse(docker.prereq_ids as string)).toEqual([sqlite.id]);
    // The lesson is a note in "Learning paths / <path>", linked from the topic, with its Key points tab.
    const control = nodes.find((n) => n.id === topicId)!;
    const note = rows('notes').find((n) => n.id === control.note_id)!;
    expect(note.body).toContain('If and loops.');
    const folders = rows('folders');
    const folder = folders.find((f) => f.id === note.folder_id)!;
    expect(folders.find((f) => f.id === folder.parent_id)!.name).toBe('Learning paths');
    expect(rows('note_tabs').find((x) => x.note_id === note.id)!.body).toBe('- if chooses\n- for repeats');
    // New sessions use both study times.
    const planned = rows('path_sessions').filter((x) => x.status === 'planned');
    expect(planned.some((x) => (x.start_minute as number) < 8 * 60)).toBe(true);
    expect(planned.every((x) => (x.start_minute as number) >= 7 * 60)).toBe(true);
  });

  it('moves a planned session, refusing a time that overlaps another', async () => {
    const upcoming = (await callTool(s.token, 'get_learning_progress', { path_id: pathId })).data.upcomingSessions;
    const [a, b] = upcoming;
    const clash = await callTool(s.token, 'update_learning_path', { path_id: pathId, reschedule_sessions: [{ session_id: a.sessionId, date: b.date, start_time: b.start }], replan: false });
    expect(clash.isError).toBe(true);
    expect(clash.text).toContain('overlap');
    const farDay = new Date(Date.now() + 400 * 86_400_000).toISOString().slice(0, 10);
    const moved = await callTool(s.token, 'update_learning_path', { path_id: pathId, reschedule_sessions: [{ session_id: a.sessionId, date: farDay, start_time: '12:00' }], replan: false });
    expect(moved.isError, moved.text).toBe(false);
    const row = (await sync(s.cookie))('path_sessions').find((x) => x.id === a.sessionId)!;
    expect(row).toMatchObject({ day: farDay, start_minute: 720, edited: 1 });
  });

  it('logs what the AI app did, with ids and counts but no text', async () => {
    const res = await server.request('/api/connections', { headers: { Cookie: s.cookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { connections: { clientId: string; name: string; permissions: string[]; lastUsedAt: string | null }[]; activity: { tool: string; status: string }[] };
    expect(body.connections).toHaveLength(1);
    expect(body.connections[0]).toMatchObject({ clientId: s.clientId, name: 'ChatGPT' });
    expect(body.connections[0].lastUsedAt).not.toBeNull();
    expect(body.activity.map((a) => a.tool)).toContain('create_learning_path');
    const logged = await server.db.execute(sql`SELECT tool, status, detail FROM mcp_audit_log WHERE user_id = ${s.user.id} AND tool = 'create_learning_path' AND status = 'ok'`);
    const detail = (logged.rows[0] as { detail: Record<string, unknown> }).detail;
    expect(detail.pathId).toBe(pathId);
    expect(JSON.stringify(detail)).not.toContain('Python');
  });
});

describe('MCP learning path tools: safety', () => {
  it('keeps each student to their own paths and drafts', async () => {
    const a = await student('owner@example.com');
    const b = await student('intruder@example.com');
    const draft = (await callTool(a.token, 'generate_learning_path', REQUEST)).data.draftId;
    await callTool(a.token, 'preview_learning_path', { draft_id: draft });
    const pathId = (await callTool(a.token, 'create_learning_path', { draft_id: draft })).data.pathId;

    expect((await callTool(b.token, 'preview_learning_path', { draft_id: draft })).isError).toBe(true);
    expect((await callTool(b.token, 'create_learning_path', { draft_id: draft })).isError).toBe(true);
    for (const [name, args] of [
      ['get_learning_progress', { path_id: pathId }],
      ['create_learning_schedule', { path_id: pathId, time_zone: TZ }],
      ['update_learning_path', { path_id: pathId, title: 'Hijacked' }],
      ['create_learning_exercises', { path_id: pathId, topics: [{ topic_id: 'x', exercises: [{ kind: 'problem', title: 'x', prompt: 'x', rubric: ['a', 'b'] }] }] }],
    ] as const) {
      const r = await callTool(b.token, name, args);
      expect(r.isError, name).toBe(true);
      expect(r.text).toContain('No learning path');
    }
    expect((await sync(b.cookie))('learning_paths')).toEqual([]);
    expect((await sync(a.cookie))('learning_paths')[0].title).not.toBe('Hijacked');
  });

  it('saves one path when the same draft is saved twice at once', async () => {
    const a = await student('double@example.com');
    const draft = (await callTool(a.token, 'generate_learning_path', REQUEST)).data.draftId;
    await callTool(a.token, 'preview_learning_path', { draft_id: draft });
    const [one, two] = await Promise.all([
      callTool(a.token, 'create_learning_path', { draft_id: draft }),
      callTool(a.token, 'create_learning_path', { draft_id: draft }),
    ]);
    expect(one.data.pathId).toBe(two.data.pathId);
    expect((await sync(a.cookie))('learning_paths')).toHaveLength(1);
  });

  it('saves nothing when a write fails part way', async () => {
    const { user, cookie } = await server.signUp('rollback@example.com');
    const at = new Date().toISOString();
    await expect(
      inTransaction(server.db, user.id, async (tx) => {
        await writeRows(tx, user.id, [{ table: 'learning_paths', row: { id: 'half-made', title: 'Half made', deleted_at: null } }], at);
        throw new Error('the database went away');
      }),
    ).rejects.toThrow('went away');
    expect((await sync(cookie))('learning_paths')).toEqual([]);
  });

  it('needs the student\'s time zone to plan the calendar', async () => {
    const a = await student('nozone@example.com');
    const { time_zone: _ignored, ...withoutZone } = REQUEST;
    const draft = (await callTool(a.token, 'generate_learning_path', withoutZone)).data;
    expect(draft.warnings.join(' ')).toContain('time zone');
    await callTool(a.token, 'preview_learning_path', { draft_id: draft.draftId });
    const pathId = (await callTool(a.token, 'create_learning_path', { draft_id: draft.draftId })).data.pathId;
    const r = await callTool(a.token, 'create_learning_schedule', { path_id: pathId });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('time zone');
    expect((await callTool(a.token, 'create_learning_schedule', { path_id: pathId, time_zone: 'Mars/Olympus' })).text).toContain('not a time zone');
  });

  it('stops working at once when the student disconnects the app', async () => {
    const a = await student('disconnect@example.com');
    expect((await callTool(a.token, 'get_user_learning_preferences')).isError).toBe(false);
    const res = await server.request(`/api/connections/${a.clientId}/disconnect`, { method: 'POST', headers: { Cookie: a.cookie } });
    expect(res.status).toBe(200);
    const after = await mcp(a.token, 'tools/call', { name: 'get_user_learning_preferences', arguments: {} });
    expect(after.status).toBe(401);
    expect(after.headers.get('www-authenticate')).toContain('invalid_token');
    // Nobody else can disconnect it for them.
    expect((await server.request('/api/connections', {})).status).toBe(401);
  });
});

describe('MCP rate limits', () => {
  let limited: Awaited<ReturnType<typeof createTestServer>>;
  beforeAll(async () => {
    limited = await createTestServer({ MCP_WRITES_PER_MINUTE: '2', MCP_PER_MINUTE: '1000' });
    useServer(limited);
  });
  afterAll(async () => {
    useServer(server);
    await limited.close();
  });

  it('limits how many changes one student can make a minute, but not reads', async () => {
    const { cookie } = await limited.signUp('busy@example.com');
    const token = await connect(cookie, await registerClient('ChatGPT'));
    const deck = (n: number) => mcp(token, 'tools/call', { name: 'create_deck', arguments: { name: `Deck ${n}`, cards: [{ front: 'a', back: 'b' }] } });
    expect((await deck(1)).status).toBe(200);
    expect((await deck(2)).status).toBe(200);
    const third = await deck(3);
    expect(third.status).toBe(429);
    expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await mcp(token, 'tools/call', { name: 'list_decks', arguments: {} })).status).toBe(200);
  });
});
