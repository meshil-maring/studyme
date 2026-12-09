import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

import type { Db } from '../db/client.ts';
import { WEEKDAY_NAMES } from '../paths/dates.ts';
import { createExercises, MAX_EXERCISES_PER_CALL } from '../paths/exercises.ts';
import { learningProgress } from '../paths/progress.ts';
import { createFromDraft, createSchedule, learningPreferences, previewDraft, resolveTimeZone, saveDraft, type Caller, type Links } from '../paths/service.ts';
import { updatePath } from '../paths/update.ts';
import { featureCheck } from '../plans/features.ts';
import { ToolError } from './store.ts';

// The learning path tools (the ChatGPT / Claude connector). The handlers only check and convert
// what the AI app sent; the work is in src/paths. The student's identity always comes from the
// access token (`caller`), never from the arguments.

export const PATH_TOOL_NAMES = [
  'get_user_learning_preferences',
  'generate_learning_path',
  'preview_learning_path',
  'create_learning_path',
  'create_learning_schedule',
  'create_learning_exercises',
  'get_learning_progress',
  'update_learning_path',
] as const;

/** Tools that only read (or keep an unapproved draft): not counted against the write rate limit. */
export const PATH_READ_TOOLS = new Set<string>(['get_user_learning_preferences', 'generate_learning_path', 'preview_learning_path', 'get_learning_progress']);

export type PathToolOptions = { links: Links; draftHours: number };
type Run = (work: () => Promise<unknown>) => Promise<CallToolResult>;

/** A new path needs a plan with learning paths (src/plans/features.ts); paths the student has work on any plan. */
async function needPathsFeature(db: Db, userId: string) {
  const check = await featureCheck(db, userId, 'learning_paths');
  if (!check.ok) throw new ToolError(`${check.message} Tell the student; don't draft or save the path.`);
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
/** Saves new things, never deletes; repeating it gives the same result. */
const SAVES = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
/** Changes what is there (moves sessions, rewrites lessons, plans the calendar again). */
const CHANGES = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;

const text = (max: number) => z.string().trim().min(1).max(max);
const id = (what: string) => z.string().min(1).max(200).describe(what);
const HHMM = /^(?:[01]?\d|2[0-3]):[0-5]\d$|^24:00$/;
const time = z.string().regex(HHMM, 'A time like "18:30" (24-hour).');
const weekday = z.enum(['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']);

const timing = {
  study_days: z.array(weekday).min(1).max(7).optional().describe('The days the student studies, e.g. ["monday","tuesday","wednesday","thursday","friday"]. Default: their latest path\'s, else weekdays.'),
  study_times: z
    .array(z.object({ start: time, end: time }))
    .min(1)
    .max(6)
    .optional()
    .describe('When they study on those days, local time, e.g. [{"start":"07:00","end":"08:00"},{"start":"19:00","end":"20:30"}]. Leave out to use their usual times.'),
  minutes_per_day: z.number().int().min(10).max(16 * 60).optional().describe('Study minutes a day, breaks not counted, e.g. 120 for two hours.'),
  break_minutes: z.number().int().min(0).max(60).optional().describe('Break between two sessions (default 10).'),
  max_session_minutes: z.number().int().min(10).max(240).optional().describe('Longest single session; longer work is split (default 45).'),
};
type Timing = { study_days?: z.infer<typeof weekday>[]; study_times?: { start: string; end: string }[]; minutes_per_day?: number; break_minutes?: number; max_session_minutes?: number };

const minuteOf = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};
function timingOf(t: Timing) {
  return {
    studyDays: t.study_days?.map((d) => WEEKDAY_NAMES.findIndex((n) => n.toLowerCase() === d)),
    studyTimes: t.study_times?.map((w) => ({ from: minuteOf(w.start), to: minuteOf(w.end) })),
    minutesPerDay: t.minutes_per_day,
    breakMinutes: t.break_minutes,
    maxSessionMinutes: t.max_session_minutes,
  };
}

const timeZone = z.string().max(80).optional().describe('The student\'s IANA time zone, e.g. "Asia/Kolkata". Remembered for next time.');
const date = z.iso.date();

const topic = z.object({
  key: z.string().trim().min(1).max(100).describe('A short id unique in this roadmap, e.g. "t1"; `prerequisites` refer to it.'),
  kind: z.enum(['topic', 'project']).default('topic').describe('"project" for something the student builds; end each module with one.'),
  title: text(200),
  description: z.string().trim().max(2000).optional().describe('1-2 sentences.'),
  objectives: z.array(z.string().trim().max(300)).max(10).optional().describe('What the student can do after it ("Write a function that …").'),
  prerequisites: z.array(z.string().trim().max(200)).max(20).optional().describe('Keys of EARLIER topics it needs.'),
  minutes: z.number().int().min(10).max(480).describe('All of it: learning + practice + quiz + revision.'),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  material: z.array(z.string().trim().max(300)).max(10).optional().describe('What to study, a few words each.'),
  activities: z.array(z.string().trim().max(300)).max(10).optional().describe('Concrete practice, a few words each.'),
});
const roadmap = z
  .object({
    title: text(200).describe('Short name, e.g. "Python for Backend Development".'),
    summary: z.string().trim().max(2000).optional().describe('2-3 sentences: what the student can do at the end.'),
    programming_language: z.string().trim().max(40).optional().describe('Lower case, e.g. "python", when it is about programming.'),
    stages: z
      .array(
        z.object({
          title: text(200),
          description: z.string().trim().max(2000).optional(),
          milestone: z.string().trim().max(500).optional().describe('What the student can do when the stage is done, checkable.'),
          modules: z.array(z.object({ title: text(200), description: z.string().trim().max(2000).optional(), topics: z.array(topic).min(1).max(12) })).min(1).max(8),
        }),
      )
      .min(1)
      .max(8),
  })
  .describe('Stages → modules → topics and projects. At most 8 stages, 8 modules a stage, 12 topics a module, 80 topics in all.');

const criteria = z
  .object({
    quiz_percent: z.number().int().min(50).max(100).optional().describe('Topic quiz score that counts as passed (default 80).'),
    exercises_required: z.boolean().optional().describe('Exercises must be solved too (default true).'),
    revision_after_days: z.number().int().min(0).max(60).optional().describe('Days after passing for the revision check (default 3; 0 = none).'),
    revision_percent: z.number().int().min(50).max(100).optional().describe('Revision check score needed (default 70).'),
  })
  .optional()
  .describe('Completion criteria for each topic.');
const criteriaOf = (c: z.infer<typeof criteria>) =>
  c
    ? {
        ...(c.quiz_percent !== undefined ? { quizPercent: c.quiz_percent } : {}),
        ...(c.exercises_required !== undefined ? { exercisesPassed: c.exercises_required } : {}),
        ...(c.revision_after_days !== undefined ? { revisionAfterDays: c.revision_after_days } : {}),
        ...(c.revision_percent !== undefined ? { revisionPercent: c.revision_percent } : {}),
      }
    : undefined;

const exercise = z.object({
  kind: z.enum(['mcq', 'coding', 'problem', 'assignment', 'mini_project', 'project']),
  title: text(200),
  prompt: text(6000).describe('The question or task. Never include the solution.'),
  difficulty: z.enum(['easy', 'medium', 'hard']).optional(),
  options: z.array(z.string().max(500)).optional().describe('mcq: exactly 4 different options.'),
  answer: z.number().int().min(0).max(3).optional().describe('mcq: index of the right option.'),
  explanation: z.string().max(3000).optional().describe('mcq / coding: why the answer is right.'),
  language: z.string().max(40).optional().describe("coding: the path's programming language."),
  entry: z.string().max(80).optional().describe('coding: name of the function the tests call.'),
  starter_code: z.string().max(5000).optional().describe('coding: the signature with an empty body.'),
  tests: z
    .array(z.object({ input: z.string().max(500).describe('A call, e.g. "add(2, 3)".'), expected: z.unknown().describe('What it returns, as JSON, e.g. 5 or [1, 2].'), visible: z.boolean().optional(), label: z.string().max(100).optional() }))
    .max(12)
    .optional()
    .describe('coding: 4-8 tests (normal and edge cases), about half hidden. The solution must pass them all.'),
  solution: z.string().max(20000).optional().describe('coding: a correct solution; problem/assignment/projects: a model answer or outline.'),
  rubric: z.array(z.string().max(300)).max(12).optional().describe('problem / assignment / projects: at least 2 points a good answer must meet.'),
  hints: z.array(z.string().max(1000)).max(5).optional().describe('Nudges, small first, never the answer.'),
});
const toRawExercise = (e: z.infer<typeof exercise>) => ({ ...e, starterCode: e.starter_code });

export function registerPathTools(server: McpServer, db: Db, caller: Caller, options: PathToolOptions, run: Run) {
  const { links } = options;

  server.registerTool(
    'get_user_learning_preferences',
    {
      title: 'Read learning preferences',
      description:
        "The student's learning preferences and existing learning paths: level, preferred language, study days and " +
        'times, minutes a day, time zone, learning style. Call it first when the student asks for a learning path, ' +
        'and ask them for anything listed in askTheStudent that the conversation hasn\'t told you.',
      annotations: READ_ONLY,
    },
    () => run(() => learningPreferences(db, caller.userId, links)),
  );

  server.registerTool(
    'generate_learning_path',
    {
      title: 'Check and draft a learning path',
      description:
        'Step 1 of making a learning path. YOU write the roadmap for the student\'s goal (stages → modules → topics and ' +
        'projects, each topic with objectives, prerequisites, minutes, material and practice activities); this checks ' +
        'it with StudyMe\'s rules, fits it to their time, and keeps it as a DRAFT. Nothing is saved to the account. ' +
        'Start at the student\'s level, order topics so each needs only earlier ones, make practice the core, end every ' +
        'module with a project, give each stage a checkable milestone, and keep the total minutes within the time they ' +
        'have (duration_days × minutes_per_day on study days). Then call preview_learning_path. To change a draft the ' +
        'student wants changed, call this again with its draft_id and the whole changed roadmap.',
      inputSchema: {
        draft_id: id('Only to replace a draft you made earlier (the student asked for changes).').optional(),
        goal: text(2000).describe('The goal in the student\'s words, e.g. "Learn Python for backend development".'),
        subject: z.string().trim().max(200).optional(),
        current_level: z.enum(['beginner', 'intermediate', 'advanced']).default('beginner'),
        target_level: z.enum(['beginner', 'intermediate', 'advanced', 'expert']).default('intermediate'),
        duration_days: z.number().int().min(1).max(730).optional().describe('How long the student wants it to take, e.g. 90.'),
        start_date: date.optional().describe('YYYY-MM-DD, default today.'),
        ...timing,
        learning_style: z.string().trim().max(500).optional().describe('e.g. "examples first, lots of practice".'),
        practice_share: z.number().min(0.2).max(0.8).optional().describe('Share of each topic\'s time for practice (default 0.5).'),
        preferred_language: z.string().trim().max(60).optional().describe('The language the student wants to learn in, e.g. "English". Remembered.'),
        time_zone: timeZone,
        completion_criteria: criteria,
        syllabus: z.string().trim().max(60_000).optional().describe('A syllabus or reference material the student gave; saved with the path as a note.'),
        reference_note_ids: z.array(z.string().min(1)).max(20).optional().describe('Ids of the student\'s notes (list_notes) the path is based on.'),
        roadmap,
      },
      annotations: READ_ONLY,
    },
    (args) =>
      run(async () => {
        await needPathsFeature(db, caller.userId);
        return saveDraft(
          db,
          caller,
          {
            draftId: args.draft_id,
            goal: args.goal,
            subject: args.subject,
            level: args.current_level,
            target: args.target_level,
            durationDays: args.duration_days,
            startDate: args.start_date,
            ...timingOf(args),
            style: args.learning_style,
            practiceShare: args.practice_share,
            timeZone: args.time_zone,
            language: args.preferred_language,
            criteria: criteriaOf(args.completion_criteria),
            syllabus: args.syllabus,
            sourceNoteIds: args.reference_note_ids,
            roadmap: { ...args.roadmap, language: args.roadmap.programming_language ?? null },
          },
          options.draftHours,
        );
      }),
  );

  server.registerTool(
    'preview_learning_path',
    {
      title: 'Preview a learning path',
      description:
        'Step 2. The draft as the student will get it: title, duration and projected finish, number of modules, topics ' +
        'and projects, the daily schedule with the first week of sessions, practice requirements, projects and ' +
        'milestones. Nothing is saved. Show it to the student clearly and ask them to approve it or ask for changes. ' +
        'Never save without their clear yes.',
      inputSchema: { draft_id: id('From generate_learning_path.') },
      annotations: READ_ONLY,
    },
    ({ draft_id }) => run(() => previewDraft(db, caller.userId, draft_id)),
  );

  server.registerTool(
    'create_learning_path',
    {
      title: 'Save an approved learning path',
      description:
        'Step 3, ONLY after the student has seen the preview and said yes. Saves the draft into their StudyMe account ' +
        'in one go (stages, modules, topics, projects, prerequisites, milestones; all or nothing) and returns the saved ' +
        'path as stored. Calling it again for the same draft returns the same path, never a copy. Then call ' +
        'create_learning_schedule. Only tell the student it is saved when this returns a pathId.',
      inputSchema: { draft_id: id('The draft the student approved.') },
      annotations: SAVES,
    },
    ({ draft_id }) =>
      run(async () => {
        await needPathsFeature(db, caller.userId);
        return createFromDraft(db, caller, draft_id, links);
      }),
  );

  server.registerTool(
    'create_learning_schedule',
    {
      title: 'Plan the study calendar',
      description:
        'Step 4. Puts a saved path\'s sessions on the student\'s calendar and starts it: for each topic, learning, ' +
        'practice and a quiz, with revision 1, 3 and 7 days later; projects in project sessions; on their study days, ' +
        'inside their study times, with breaks between sessions and never overlapping their other paths. Needs their ' +
        'time zone. Safe to call again (e.g. after they change their times): planned sessions are replaced, done and ' +
        'missed ones are kept.',
      inputSchema: {
        path_id: id('From create_learning_path or get_user_learning_preferences.'),
        time_zone: timeZone,
        start_date: date.optional().describe('YYYY-MM-DD to start on a later day; default the path\'s start date or today.'),
        duration_days: z.number().int().min(1).max(730).optional().describe('Change the target length.'),
        ...timing,
      },
      annotations: CHANGES,
    },
    (args) =>
      run(() =>
        createSchedule(db, caller, { pathId: args.path_id, timeZone: args.time_zone, startDate: args.start_date, durationDays: args.duration_days, ...timingOf(args) }, links),
      ),
  );

  server.registerTool(
    'create_learning_exercises',
    {
      title: 'Add practice exercises',
      description:
        `Adds practice to a saved path's topics (up to ${MAX_EXERCISES_PER_CALL} a call): "mcq" (quiz questions), ` +
        '"coding" (a function with tests), "problem" (a conceptual or worked problem), "assignment" (a practical task), ' +
        '"mini_project" and "project". Each is checked like StudyMe\'s own: coding ones need a correct solution that ' +
        'passes every test (the app runs JavaScript and Python ones before the student sees them), written ones a ' +
        'rubric. Exercises already on the topic (same title) are not added twice. Topic ids come from ' +
        'get_learning_progress.',
      inputSchema: {
        path_id: id('The learning path.'),
        topics: z
          .array(z.object({ topic_id: id('A topic or project of the path.'), exercises: z.array(exercise).min(1).max(20) }))
          .min(1)
          .max(40),
      },
      annotations: SAVES,
    },
    ({ path_id, topics }) =>
      run(() => createExercises(db, caller, path_id, topics.map((t) => ({ nodeId: t.topic_id, exercises: t.exercises.map(toRawExercise) })))),
  );

  server.registerTool(
    'get_learning_progress',
    {
      title: 'Read learning progress',
      description:
        "How the student is doing, as StudyMe measures it: completed modules and topics, quiz and exercise results, " +
        'each topic\'s mastery (completed is not mastered), upcoming sessions, weak topics and what to revise. Without ' +
        'path_id, an overview of all their paths. Also lists topic, module and session ids for the other tools.',
      inputSchema: { path_id: id('One path for full detail.').optional(), time_zone: timeZone },
      annotations: READ_ONLY,
    },
    ({ path_id, time_zone }) =>
      run(async () => learningProgress(db, caller.userId, path_id, await resolveTimeZone(db, caller.userId, time_zone), links)),
  );

  const topicsToAdd = z.array(topic).min(1).max(12);
  const toTopics = (list: z.infer<typeof topicsToAdd>) => list.map((t) => ({ ...t, prerequisites: t.prerequisites ?? [] }));

  server.registerTool(
    'update_learning_path',
    {
      title: 'Change a learning path',
      description:
        'Changes a saved path when the student asks: rename it or update its goal, change its length or study days and ' +
        'times, add modules (to a stage, or in a new stage) or topics (to a module), move planned sessions, add or ' +
        'rewrite topic lessons (saved as notes in the path\'s folder), and add exercises. Completed topics, studied and ' +
        'missed sessions and results are never removed. An active path\'s calendar is planned again after changes to ' +
        'its roadmap or timing. Read get_learning_progress first for the ids.',
      inputSchema: {
        path_id: id('The learning path.'),
        title: z.string().trim().min(1).max(200).optional(),
        goal: z.string().trim().min(1).max(2000).optional(),
        subject: z.string().trim().max(200).optional(),
        target_level: z.enum(['beginner', 'intermediate', 'advanced', 'expert']).optional(),
        duration_days: z.number().int().min(1).max(730).optional().describe('New length, counted from the start date.'),
        ...timing,
        time_zone: timeZone,
        completion_criteria: criteria,
        add_modules: z
          .array(
            z.object({
              stage_id: id('An existing stage to add it to.').optional(),
              new_stage: z.object({ title: text(200), description: z.string().max(2000).optional(), milestone: z.string().max(500).optional() }).optional().describe('Or a new stage at the end.'),
              title: text(200),
              description: z.string().trim().max(2000).optional(),
              topics: topicsToAdd.describe('Prerequisites may be ids of topics already in the path, keys of topics in this call, or titles.'),
            }),
          )
          .max(8)
          .optional(),
        add_topics: z.array(z.object({ module_id: id('An existing module.'), topics: topicsToAdd })).max(8).optional(),
        reschedule_sessions: z
          .array(z.object({ session_id: id('A planned session (get_learning_progress lists upcoming ones).'), date, start_time: time }))
          .max(50)
          .optional()
          .describe('Moves planned sessions; refused if it would overlap another session.'),
        lessons: z
          .array(
            z.object({
              topic_id: id('The topic.'),
              body: text(100_000).describe('The lesson, with "## " sections: In simple words, In detail, Examples, Key points.'),
              key_points: z.array(z.string().trim().min(1).max(300)).max(12).optional(),
            }),
          )
          .max(10)
          .optional(),
        add_exercises: z
          .array(z.object({ topic_id: id('A topic or project.'), exercises: z.array(exercise).min(1).max(20) }))
          .max(20)
          .optional(),
        replan: z.boolean().optional().describe('Plan the calendar again (default: when the roadmap or timing changed).'),
      },
      annotations: CHANGES,
    },
    (args) =>
      run(() => {
        if (args.add_modules?.some((m) => !m.stage_id && !m.new_stage)) throw new ToolError('Each of add_modules needs stage_id or new_stage.');
        return updatePath(
          db,
          caller,
          {
            pathId: args.path_id,
            title: args.title,
            goal: args.goal,
            subject: args.subject,
            target: args.target_level,
            durationDays: args.duration_days,
            timeZone: args.time_zone,
            ...timingOf(args),
            criteria: criteriaOf(args.completion_criteria),
            addModules: args.add_modules?.map((m) => ({ stageId: m.stage_id, newStage: m.new_stage, title: m.title, description: m.description, topics: toTopics(m.topics) })),
            addTopics: args.add_topics?.map((t) => ({ moduleId: t.module_id, topics: toTopics(t.topics) })),
            reschedule: args.reschedule_sessions?.map((s) => ({ sessionId: s.session_id, date: s.date, startMinute: minuteOf(s.start_time) })),
            lessons: args.lessons?.map((l) => ({ nodeId: l.topic_id, body: l.body, keyPoints: l.key_points })),
            exercises: args.add_exercises?.map((t) => ({ nodeId: t.topic_id, exercises: t.exercises.map(toRawExercise) })),
            replan: args.replan,
          },
          links,
        );
      }),
  );
}
