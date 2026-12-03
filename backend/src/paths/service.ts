import { randomUUID } from 'node:crypto';

import { and, eq, lt, sql } from 'drizzle-orm';

import { checkPlan, type CheckedPlan } from '../ai/path-actions.ts';
import { AiError } from '../ai/model.ts';
import type { Db } from '../db/client.ts';
import { mcpPathDrafts, mcpUserSettings } from '../db/schema.ts';
import { cleanDiagrams } from '../mcp/diagrams.ts';
import { ensureFolderPath, folderPaths, type FolderRow } from '../mcp/store.ts';
import { agenda, availabilityText, kindTotals, overlapsIn, planCalendar, studyDaysBetween } from './calendar.ts';
import { addDays, clock, dayKey, fromDayKey, isTimeZone, localNow } from './dates.ts';
import {
  completion,
  DEFAULT_AVAILABILITY,
  DEFAULT_CRITERIA,
  studyItems,
  tidyAvailability,
  tidyCriteria,
  tidyWindows,
  toNode,
  windowsTotal,
  type Availability,
  type Level,
  type MasteryCriteria,
  type TargetLevel,
  type TimeWindow,
} from './model.ts';
import { nodeRows, pathRow, planToNodes, type RowData } from './rows.ts';
import { remainingWork, schedule } from './schedule.ts';
import { inTransaction, listPaths, liveData, liveDataById, loadPath, otherActiveSessions, ToolError, writeRows, type Conn, type Write } from './store.ts';

// Learning paths for AI apps (the MCP tools in src/mcp/path-tools.ts call these). The AI app
// writes the roadmap; this checks it with the same rules as the in-app AI's (checkPlan), keeps it
// as a draft the student hasn't approved, previews it, and only then saves it into the student's
// account as the same rows the app makes, so it appears in the app's Learning paths screens on the
// next sync. The calendar is made by the app's own scheduler rules (schedule.ts).

/** Who is calling: the user the access token belongs to, and the AI app. */
export type Caller = { userId: string; clientId: string | null; appName: string };

export type Links = { appURL: string; appScheme: string };

export const pathLinks = (links: Links, pathId: string) => ({
  web: `${links.appURL}/paths/${pathId}`,
  app: `${links.appScheme}://paths/${pathId}`,
});

// --- what the server knows about the student ---------------------------------------------------

export async function getSettings(db: Db, userId: string): Promise<{ timeZone: string | null; language: string | null }> {
  const [row] = await db.select().from(mcpUserSettings).where(eq(mcpUserSettings.userId, userId));
  return { timeZone: row?.timeZone ?? null, language: row?.language ?? null };
}

/** Remembers a time zone or language the AI app passed, for the next conversation. */
export async function rememberSettings(db: Db, userId: string, change: { timeZone?: string; language?: string }) {
  const values = {
    ...(change.timeZone ? { timeZone: change.timeZone } : {}),
    ...(change.language ? { language: change.language.slice(0, 60) } : {}),
  };
  if (Object.keys(values).length === 0) return;
  const updatedAt = new Date().toISOString();
  await db
    .insert(mcpUserSettings)
    .values({ userId, ...values, updatedAt })
    .onConflictDoUpdate({ target: mcpUserSettings.userId, set: { ...values, updatedAt } });
}

/** The time zone to use: the one given (checked), else the one remembered. */
export async function resolveTimeZone(db: Db, userId: string, given: string | undefined): Promise<string | null> {
  if (given) {
    if (!isTimeZone(given)) throw new ToolError(`"${given}" is not a time zone. Use an IANA name such as "Asia/Kolkata" or "America/New_York".`);
    await rememberSettings(db, userId, { timeZone: given });
    return given;
  }
  return (await getSettings(db, userId)).timeZone;
}

export async function learningPreferences(db: Db, userId: string, links: Links) {
  const [settings, paths, allNodes] = await Promise.all([getSettings(db, userId), listPaths(db, userId), liveData(db, userId, 'path_nodes')]);
  const nodesOf = (pathId: string) => allNodes.filter((n) => n.path_id === pathId).map(toNode);
  const latest = paths.find((p) => p.status === 'active') ?? paths[0] ?? null;
  const ask = [
    ...(settings.timeZone ? [] : ['time zone (pass time_zone, e.g. "Asia/Kolkata", so sessions land at the right local time)']),
    ...(settings.language ? [] : ['preferred language for lessons']),
    ...(latest ? [] : ['current level', 'study days and times', 'minutes a day']),
  ];
  return {
    timeZone: settings.timeZone,
    preferredLanguage: settings.language,
    currentLevel: latest?.level ?? null,
    availability: latest ? availabilityText(latest.availability) : null,
    learningStyle: latest?.preferences.style || null,
    practiceShare: latest?.preferences.practiceShare ?? null,
    basedOn: latest ? `the learning path "${latest.title}"` : 'nothing yet: the student has no learning paths',
    learningPaths: paths.map((p) => {
      const c = completion(nodesOf(p.id));
      return {
        id: p.id,
        title: p.title,
        subject: p.subject,
        status: p.status,
        level: p.level,
        target: p.target,
        startDate: p.startDate,
        endDate: p.endDate,
        topics: c.total,
        topicsCompleted: c.done,
        percentComplete: c.percent,
        open: pathLinks(links, p.id),
      };
    }),
    askTheStudent: ask,
  };
}

// --- drafts ------------------------------------------------------------------------------------

export type DraftRequest = {
  draftId?: string;
  goal: string;
  subject?: string;
  level: Level;
  target: TargetLevel;
  durationDays?: number;
  startDate?: string;
  studyDays?: number[];
  studyTimes?: TimeWindow[];
  minutesPerDay?: number;
  breakMinutes?: number;
  maxSessionMinutes?: number;
  style?: string;
  practiceShare?: number;
  timeZone?: string;
  language?: string;
  criteria?: Partial<MasteryCriteria>;
  syllabus?: string;
  sourceNoteIds?: string[];
  roadmap: unknown;
};

type DraftSettings = {
  goal: string;
  subject: string;
  level: Level;
  target: TargetLevel;
  startDate: string;
  endDate: string | null;
  durationDays: number | null;
  availability: Availability;
  style: string;
  practiceShare: number;
  timeZone: string | null;
  language: string | null;
  criteria: MasteryCriteria;
  syllabus: string | null;
  sourceNoteIds: string[];
};
type DraftData = { settings: DraftSettings; plan: CheckedPlan; warnings: string[] };

/**
 * The student's study days and times: what the AI app passed, else their latest path's, else the
 * app's defaults. With a daily time but no study times, one study time is made for it (with room
 * for breaks), and the AI app is told so it can check with the student.
 */
export function resolveAvailability(req: Pick<DraftRequest, 'studyDays' | 'studyTimes' | 'minutesPerDay' | 'breakMinutes' | 'maxSessionMinutes'>, previous: Availability | null) {
  const base = previous ?? DEFAULT_AVAILABILITY;
  const notes: string[] = [];
  const maxSessionMinutes = req.maxSessionMinutes ?? base.maxSessionMinutes;
  const breakMinutes = req.breakMinutes ?? base.breakMinutes;
  let windows = req.studyTimes ? tidyWindows(req.studyTimes) : [];
  const minutesPerDay = req.minutesPerDay ?? (windows.length ? windowsTotal(windows) : base.minutesPerDay);
  if (req.studyTimes && windows.length === 0) throw new ToolError(`study_times must each be at least 15 minutes long, e.g. {"start":"18:00","end":"20:00"}.`);
  if (windows.length === 0) {
    if (windowsTotal(base.windows) >= minutesPerDay) windows = base.windows;
    else {
      const sessions = Math.max(1, Math.ceil(minutesPerDay / maxSessionMinutes));
      const span = Math.min(24 * 60, minutesPerDay + (sessions - 1) * breakMinutes);
      const from = Math.max(0, Math.min(base.windows[0]?.from ?? 18 * 60, 24 * 60 - span));
      windows = [{ from, to: from + span }];
    }
    notes.push(
      `No study times were given, so sessions are planned ${windows.map((w) => `${clock(w.from)}–${clock(w.to)}`).join(' and ')}. ` +
        'Ask the student whether another time suits them better.',
    );
  }
  if (windowsTotal(windows) < minutesPerDay) {
    notes.push(`The study times add up to ${windowsTotal(windows)} minutes, less than the ${minutesPerDay} minutes a day asked for, so ${windowsTotal(windows)} minutes a day are planned.`);
  }
  const availability = tidyAvailability({ days: req.studyDays ?? base.days, windows, minutesPerDay, breakMinutes, maxSessionMinutes });
  if (availability.days.length === 0) throw new ToolError('study_days needs at least one day (0 = Sunday … 6 = Saturday).');
  return { availability, notes };
}

function checkRoadmap(roadmap: unknown): CheckedPlan {
  try {
    return checkPlan(roadmap);
  } catch (error) {
    if (error instanceof AiError) {
      throw new ToolError(
        'The roadmap has no usable topics. Send stages → modules → topics, each topic with at least a title ' +
          '(see the roadmap field of this tool).',
      );
    }
    throw error;
  }
}

const planTopics = (plan: CheckedPlan) => plan.stages.flatMap((s) => s.modules.flatMap((m) => m.topics));

/**
 * Checks the AI app's roadmap and the student's settings and keeps them as a draft. Nothing is
 * added to the student's account. With `draftId`, replaces that draft (the student asked for
 * changes), which then needs previewing again.
 */
export async function saveDraft(db: Db, caller: Caller, req: DraftRequest, hours: number, now: Date = new Date()) {
  const plan = checkRoadmap(req.roadmap);
  const timeZone = await resolveTimeZone(db, caller.userId, req.timeZone);
  if (req.language) await rememberSettings(db, caller.userId, { language: req.language });
  const today = localNow(timeZone ?? 'UTC', now).day;
  const startDate = req.startDate ?? today;
  if (startDate < today) throw new ToolError(`start_date ${startDate} is in the past (today is ${today} for the student).`);

  const previous = (await listPaths(db, caller.userId))[0]?.availability ?? null;
  const { availability, notes } = resolveAvailability(req, previous);
  const endDate = req.durationDays ? dayKey(addDays(fromDayKey(startDate), req.durationDays - 1)) : null;

  // Notes the AI app passed as reference material must be the student's own.
  const sourceNoteIds: string[] = [];
  for (const id of req.sourceNoteIds ?? []) {
    if (!(await liveDataById(db, caller.userId, 'notes', id))) throw new ToolError(`No note with id ${id}. Use list_notes to find the student's notes.`);
    sourceNoteIds.push(id);
  }

  const warnings = [...notes];
  if (!timeZone) warnings.push('The student\'s time zone is unknown, so "today" is taken in UTC. Pass time_zone to plan in their local time.');
  const fixes = plan.fixes;
  if (fixes.droppedTopics) warnings.push(`${fixes.droppedTopics} topic(s) were left out: repeated, untitled, or over the limits (8 stages, 8 modules a stage, 12 topics a module, 80 topics).`);
  if (fixes.droppedPrereqs) warnings.push(`${fixes.droppedPrereqs} prerequisite link(s) were dropped: unknown, circular, or pointing at a later topic.`);
  if (fixes.reordered) warnings.push(`${fixes.reordered} topic(s) were moved within their module so each comes after what it needs.`);
  const needed = planTopics(plan).reduce((sum, t) => sum + t.minutes, 0);
  if (endDate) {
    const daily = Math.min(availability.minutesPerDay, windowsTotal(availability.windows));
    const available = studyDaysBetween(availability, startDate, endDate) * daily;
    if (needed > available) {
      warnings.push(
        `The topics need about ${Math.round(needed / 60)} hours, but the student has about ${Math.round(available / 60)} hours ` +
          `in ${req.durationDays} days. Shorten the roadmap, or the preview will show it finishing after ${endDate}.`,
      );
    }
  }

  const data: DraftData = {
    settings: {
      goal: req.goal,
      subject: req.subject ?? '',
      level: req.level,
      target: req.target,
      startDate,
      endDate,
      durationDays: req.durationDays ?? null,
      availability,
      style: req.style ?? '',
      practiceShare: req.practiceShare ?? 0.5,
      timeZone,
      language: req.language ?? null,
      criteria: tidyCriteria({ ...DEFAULT_CRITERIA, ...req.criteria }),
      syllabus: req.syllabus?.trim() || null,
      sourceNoteIds,
    },
    plan,
    warnings,
  };

  const at = now.toISOString();
  const expiresAt = new Date(now.getTime() + hours * 3600_000).toISOString();
  // Tidy up this user's expired drafts while here.
  await db.delete(mcpPathDrafts).where(and(eq(mcpPathDrafts.userId, caller.userId), lt(mcpPathDrafts.expiresAt, at)));

  let draftId = req.draftId;
  if (draftId) {
    const [existing] = await db.select().from(mcpPathDrafts).where(and(eq(mcpPathDrafts.id, draftId), eq(mcpPathDrafts.userId, caller.userId)));
    if (!existing) throw new ToolError(`No draft with id ${draftId} (drafts are kept for ${hours} hours). Leave out draft_id to make a new one.`);
    if (existing.savedPathId) {
      throw new ToolError(`That draft is already saved as learning path ${existing.savedPathId}. Use update_learning_path to change it.`);
    }
    await db
      .update(mcpPathDrafts)
      .set({ draft: data as unknown as Record<string, unknown>, previewedAt: null, updatedAt: at, expiresAt })
      .where(eq(mcpPathDrafts.id, draftId));
  } else {
    draftId = randomUUID();
    await db.insert(mcpPathDrafts).values({
      id: draftId,
      userId: caller.userId,
      clientId: caller.clientId,
      draft: data as unknown as Record<string, unknown>,
      createdAt: at,
      updatedAt: at,
      expiresAt,
    });
  }

  const topics = planTopics(plan);
  return {
    draftId,
    saved: false,
    title: plan.title || req.goal.slice(0, 80),
    summary: plan.summary,
    totals: {
      stages: plan.stages.length,
      modules: plan.stages.reduce((n, s) => n + s.modules.length, 0),
      topics: topics.filter((t) => t.kind === 'topic').length,
      projects: topics.filter((t) => t.kind === 'project').length,
      hours: Math.round(needed / 6) / 10,
    },
    warnings,
    next: 'Nothing is saved yet. Call preview_learning_path with this draft_id and show the student the preview.',
  };
}

async function loadDraft(conn: Conn, userId: string, draftId: string, forUpdate = false) {
  const query = (conn as Db)
    .select()
    .from(mcpPathDrafts)
    .where(and(eq(mcpPathDrafts.id, draftId), eq(mcpPathDrafts.userId, userId)));
  const [row] = forUpdate ? await query.for('update') : await query;
  if (!row) throw new ToolError(`No draft with id ${draftId}. Make one with generate_learning_path.`);
  return { row, data: row.draft as unknown as DraftData };
}

/** The draft's calendar worked out without saving it, keeping clear of the student's other paths. */
async function draftCalendar(db: Db, userId: string, data: DraftData, now: Date) {
  const { settings, plan } = data;
  const ids = (() => {
    let n = 0;
    return () => `draft-${++n}`;
  })();
  const at = now.toISOString();
  const nodes = nodeRows('draft', planToNodes(plan, ids), at).map(toNode);
  const local = localNow(settings.timeZone ?? 'UTC', now);
  const others = await otherActiveSessions(db, userId, '');
  const work = remainingWork(studyItems(nodes), [], settings.availability, settings.practiceShare);
  const later = settings.startDate > local.day;
  const result = schedule({
    ...work,
    availability: settings.availability,
    startDay: later ? settings.startDate : local.day,
    notBefore: later ? undefined : local.minute,
    busy: others.filter((s) => s.day >= local.day && (s.status === 'planned' || s.status === 'done')),
    endDay: settings.endDate,
  });
  const titles = new Map(nodes.map((n) => [n.id, n.title]));
  return { nodes, result, titleOf: (id: string | null) => (id ? (titles.get(id) ?? '') : '') };
}

/** What the student sees before saying yes. Marks the draft as previewed. */
export async function previewDraft(db: Db, userId: string, draftId: string, now: Date = new Date()) {
  const { row, data } = await loadDraft(db, userId, draftId);
  if (row.savedPathId) throw new ToolError(`That draft is already saved as learning path ${row.savedPathId}.`);
  const { settings, plan } = data;
  const { result, titleOf } = await draftCalendar(db, userId, data, now);
  const topics = planTopics(plan);
  const totalMinutes = topics.reduce((sum, t) => sum + t.minutes, 0);
  const days = result.lastDay ? Math.round((fromDayKey(result.lastDay).getTime() - fromDayKey(settings.startDate).getTime()) / 86_400_000) + 1 : 0;

  await db.update(mcpPathDrafts).set({ previewedAt: now.toISOString() }).where(eq(mcpPathDrafts.id, draftId));

  return {
    draftId,
    saved: false,
    title: plan.title || settings.goal.slice(0, 80),
    summary: plan.summary,
    goal: settings.goal,
    subject: settings.subject,
    level: `${settings.level} → ${settings.target}`,
    programmingLanguage: plan.language,
    duration: {
      requestedDays: settings.durationDays,
      startDate: settings.startDate,
      targetEndDate: settings.endDate,
      projectedLastStudyDay: result.lastDay,
      projectedDays: days,
      finishesLate: result.late,
      sessionsThatDidNotFit: result.unplaced,
    },
    totals: {
      stages: plan.stages.length,
      modules: plan.stages.reduce((n, s) => n + s.modules.length, 0),
      topics: topics.filter((t) => t.kind === 'topic').length,
      projects: topics.filter((t) => t.kind === 'project').length,
      studyHours: Math.round(totalMinutes / 6) / 10,
      sessions: result.sessions.length,
    },
    dailySchedule: {
      ...availabilityText(settings.availability),
      timeZone: settings.timeZone ?? 'UTC (not known yet)',
      sessionsByKind: kindTotals(result.sessions),
      firstWeek: agenda(result.sessions, titleOf, 7),
    },
    practiceRequirements: {
      perTopic:
        `Each topic has learning, practice (${Math.round(settings.practiceShare * 100)}% of its time after the quiz and revision), ` +
        `a quiz, and revision ${[1, 3, 7].join(', ')} days later.`,
      masteryCriteria: settings.criteria,
      practiceActivities: topics.reduce((n, t) => n + t.activities.length, 0),
    },
    projects: topics.filter((t) => t.kind === 'project').map((t) => ({ title: t.title, hours: Math.round(t.minutes / 6) / 10 })),
    milestones: plan.stages.filter((s) => s.milestone).map((s) => ({ stage: s.title, milestone: s.milestone })),
    outline: plan.stages.map((s) => ({
      stage: s.title,
      modules: s.modules.map((m) => ({ module: m.title, topics: m.topics.map((t) => `${t.kind === 'project' ? '[Project] ' : ''}${t.title} (${t.minutes} min)`) })),
    })),
    syllabusSaved: Boolean(settings.syllabus),
    warnings: data.warnings,
    next:
      'Show this to the student and ask whether to save it. For changes, call generate_learning_path again with this ' +
      'draft_id and the changed roadmap. Only when they say yes, call create_learning_path.',
  };
}

// --- saving ------------------------------------------------------------------------------------

/** "Learning paths" → <path title>: where the app keeps a path's lessons (mobile/src/data/path-lessons.ts). */
export const PATHS_FOLDER = 'Learning paths';

/**
 * The path's lessons folder, made if needed: rows to add, and its id. `folders` gets the new ones.
 */
export function pathFolder(folders: FolderRow[], folderId: string | null, title: string, at: string, createdBy: string) {
  if (folderId && folders.some((f) => f.id === folderId)) return { id: folderId, rows: [] as Write[] };
  const made = ensureFolderPath(folders, [PATHS_FOLDER, title.slice(0, 100)], at, createdBy);
  return { id: made.id!, rows: made.rows.map((r) => ({ table: r.table, row: r.data as RowData })) };
}

export function noteRow(folderId: string, title: string, body: string, createdBy: string, at: string): RowData {
  return {
    id: randomUUID(),
    folder_id: folderId,
    title: title.slice(0, 200),
    style: 'plain',
    body: cleanDiagrams(body, 'body') ?? '',
    cornell_rows: '[]',
    summary: '',
    created_by: createdBy,
    created_at: at,
    updated_at: at,
    deleted_at: null,
    favorited_at: null,
  };
}

/** What was saved, read back from the database (not from what was sent). */
export async function savedSummary(conn: Conn, userId: string, pathId: string, links: Links) {
  const state = await loadPath(conn, userId, pathId);
  const count = (kind: string) => state.nodes.filter((n) => n.kind === kind).length;
  return {
    pathId,
    title: state.path.title,
    status: state.path.status,
    startDate: state.path.startDate,
    endDate: state.path.endDate,
    saved: { stages: count('stage'), modules: count('module'), topics: count('topic'), projects: count('project'), milestones: count('milestone') },
    prerequisiteLinks: state.nodes.reduce((n, x) => n + x.prereqIds.length, 0),
    plannedSessions: state.sessions.filter((s) => s.status === 'planned').length,
    open: pathLinks(links, pathId),
  };
}

/**
 * Saves a previewed draft into the student's account, all of it or nothing: the path, its
 * stages, modules, topics, projects and milestones with their prerequisites, and the syllabus as a
 * note. Saving the same draft again returns the path already saved. The path is saved as a draft
 * in the app until its calendar is made (create_learning_schedule), like the app's own flow.
 */
export async function createFromDraft(db: Db, caller: Caller, draftId: string, links: Links, now: Date = new Date()) {
  const at = now.toISOString();
  const outcome = await inTransaction(db, caller.userId, async (tx) => {
    const { row, data } = await loadDraft(tx, caller.userId, draftId, true);
    if (row.savedPathId) {
      if (!(await liveDataById(tx, caller.userId, 'learning_paths', row.savedPathId))) {
        throw new ToolError('This roadmap was saved and the student has since deleted it. Make a new draft if they want it again.');
      }
      return { pathId: row.savedPathId, alreadySaved: true };
    }
    if (!row.previewedAt) {
      throw new ToolError('Show the student the roadmap first: call preview_learning_path with this draft_id, and save only after they approve it.');
    }
    if (row.expiresAt < at) throw new ToolError('This draft has expired. Make it again with generate_learning_path.');

    const { settings, plan } = data;
    const title = plan.title || settings.goal.slice(0, 80);
    const pathId = randomUUID();
    const writes: Write[] = [];

    // The syllabus or reference material, kept as a note in the path's lessons folder.
    let folderId: string | null = null;
    const sourceNoteIds = [...settings.sourceNoteIds];
    if (settings.syllabus) {
      const folders = (await liveData(tx, caller.userId, 'folders')) as FolderRow[];
      const folder = pathFolder(folders, null, title, at, caller.appName);
      folderId = folder.id;
      writes.push(...folder.rows);
      const note = noteRow(folderId, `${title}: syllabus`, settings.syllabus, caller.appName, at);
      writes.push({ table: 'notes', row: note });
      sourceNoteIds.push(note.id);
    }

    writes.push({
      table: 'learning_paths',
      row: pathRow(
        {
          id: pathId,
          title,
          goal: settings.goal,
          subject: settings.subject,
          level: settings.level,
          target: settings.target,
          availability: settings.availability,
          preferences: { style: settings.style, practiceShare: settings.practiceShare, sourceNoteIds, notify: true, codeLanguage: plan.language },
          status: 'draft',
          startDate: settings.startDate,
          endDate: settings.endDate,
          folderId,
          createdBy: caller.appName,
        },
        at,
      ),
    });
    const nodes = planToNodes(plan).map((n) => (n.kind === 'topic' || n.kind === 'project' ? { ...n, criteria: settings.criteria } : n));
    for (const row of nodeRows(pathId, nodes, at)) writes.push({ table: 'path_nodes', row });
    await writeRows(tx, caller.userId, writes, at);

    // Only one save per draft, even if two arrive at once.
    const claimed = await tx
      .update(mcpPathDrafts)
      .set({ savedPathId: pathId, updatedAt: at })
      .where(and(eq(mcpPathDrafts.id, draftId), sql`${mcpPathDrafts.savedPathId} IS NULL`))
      .returning({ id: mcpPathDrafts.id });
    if (claimed.length !== 1) throw new Error('The draft was saved by another request at the same time.');
    return { pathId, alreadySaved: false };
  });

  const summary = await savedSummary(db, caller.userId, outcome.pathId, links);
  return {
    ...summary,
    alreadySaved: outcome.alreadySaved,
    next: summary.plannedSessions
      ? 'Saved. The student will see it in StudyMe → Learning paths after the app syncs.'
      : 'Saved. Now call create_learning_schedule with this path_id to put its sessions on the student\'s calendar and start it.',
  };
}

// --- the calendar ------------------------------------------------------------------------------

export type ScheduleRequest = {
  pathId: string;
  timeZone?: string;
  startDate?: string;
  studyDays?: number[];
  studyTimes?: TimeWindow[];
  minutesPerDay?: number;
  breakMinutes?: number;
  maxSessionMinutes?: number;
  durationDays?: number;
};

/**
 * Makes (or makes again) a path's calendar and starts the path, like the app's startPath and "Plan
 * again". Safe to repeat: planned sessions still to come are replaced, never doubled; done, missed
 * and moved ones stay.
 */
export async function createSchedule(db: Db, caller: Caller, req: ScheduleRequest, links: Links, now: Date = new Date()) {
  const timeZone = await resolveTimeZone(db, caller.userId, req.timeZone);
  if (!timeZone) {
    throw new ToolError('The student\'s time zone is needed to place sessions at the right local time. Ask them, then pass time_zone (e.g. "Europe/London").');
  }
  const local = localNow(timeZone, now);
  const at = now.toISOString();
  const changesTiming =
    req.studyDays !== undefined || req.studyTimes !== undefined || req.minutesPerDay !== undefined || req.breakMinutes !== undefined || req.maxSessionMinutes !== undefined;

  const result = await inTransaction(db, caller.userId, async (tx) => {
    const state = await loadPath(tx, caller.userId, req.pathId);
    const { path } = state;
    if (path.status === 'paused' || path.status === 'archived' || path.status === 'completed') {
      throw new ToolError(`This path is ${path.status}. The student can resume it in StudyMe (path → Settings), which plans its calendar again.`);
    }
    if (studyItems(state.nodes).length === 0) throw new ToolError('This path has no topics yet. Add some with update_learning_path first.');
    if (req.startDate && req.startDate < local.day) throw new ToolError(`start_date ${req.startDate} is in the past (today is ${local.day} for the student).`);

    const availability = changesTiming ? resolveAvailability(req, path.availability).availability : path.availability;
    const startDate = req.startDate ?? (path.startDate && path.startDate > local.day ? path.startDate : (path.startDate ?? local.day));
    const endDate = req.durationDays ? dayKey(addDays(fromDayKey(startDate), req.durationDays - 1)) : path.endDate;
    const others = await otherActiveSessions(tx, caller.userId, path.id);

    const plan = planCalendar({
      pathId: path.id,
      availability,
      practiceShare: path.preferences.practiceShare,
      endDate,
      nodes: state.nodes,
      sessionRows: state.sessionRows,
      sessions: state.sessions,
      others,
      today: local.day,
      nowMinute: local.minute,
      startDay: startDate,
      at,
    });
    const writes: Write[] = plan.writes.map((row) => ({ table: 'path_sessions', row }));
    writes.push({
      table: 'learning_paths',
      row: {
        ...state.row,
        status: 'active',
        availability: JSON.stringify(availability),
        start_date: path.startDate && path.startDate <= local.day && !req.startDate ? path.startDate : startDate,
        end_date: endDate,
        paused_at: null,
        updated_at: at,
      },
    });
    await writeRows(tx, caller.userId, writes, at);

    // Check what was saved: no two sessions on any active path overlap.
    const saved = await loadPath(tx, caller.userId, path.id);
    const overlaps = overlapsIn([...saved.sessions, ...others]);
    if (overlaps > 0) throw new Error(`The new calendar overlaps itself (${overlaps}); nothing was saved.`);
    const titles = new Map(state.nodes.map((n) => [n.id, n.title]));
    return { plan, availability, startDate, endDate, titleOf: (id: string | null) => (id ? (titles.get(id) ?? '') : '') };
  });

  const { plan } = result;
  return {
    pathId: req.pathId,
    status: 'active',
    timeZone,
    startDate: result.startDate,
    targetEndDate: result.endDate,
    sessionsPlanned: plan.added.length,
    missedSessionsMarked: plan.missed,
    plannedSessionsReplaced: plan.removed,
    lastStudyDay: plan.lastDay,
    finishesLate: plan.late,
    sessionsThatDidNotFit: plan.unplaced,
    overlappingSessions: 0,
    schedule: availabilityText(result.availability),
    sessionsByKind: kindTotals(plan.added),
    firstWeek: agenda(plan.added, result.titleOf, 7),
    open: pathLinks(links, req.pathId),
  };
}
