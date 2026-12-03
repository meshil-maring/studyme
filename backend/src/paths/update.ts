import { randomUUID } from 'node:crypto';

import type { Db } from '../db/client.ts';
import type { FolderRow } from '../mcp/store.ts';
import { planCalendar } from './calendar.ts';
import { addDays, clock, dayKey, fromDayKey, localNow } from './dates.ts';
import { exerciseWrites, type ExerciseBatch } from './exercises.ts';
import { buildTree, inOrder, parseJson, tidyAvailability, toNode, toSession, type Difficulty, type MasteryCriteria, type PathNode, type TargetLevel, type TimeWindow } from './model.ts';
import { nodeRows, type NewNode, type RowData } from './rows.ts';
import { overlaps } from './schedule.ts';
import { noteRow, pathFolder, resolveAvailability, resolveTimeZone, savedSummary, type Caller, type Links } from './service.ts';
import { inTransaction, liveData, liveDataById, loadPath, otherActiveSessions, ToolError, writeRows, type Write } from './store.ts';

// Changes to a saved learning path that an AI app makes for the student. Everything here adds or
// changes; nothing deletes. Completed topics, done and missed sessions, attempts and lessons are
// never removed: only sessions still planned are moved or planned again, as in the app.

export type TopicInput = {
  key?: string;
  kind: 'topic' | 'project';
  title: string;
  description?: string;
  objectives?: string[];
  /** Ids of topics already in the path, keys of topics added in this call, or their titles. */
  prerequisites?: string[];
  minutes: number;
  difficulty?: Difficulty;
  material?: string[];
  activities?: string[];
};

export type UpdateRequest = {
  pathId: string;
  title?: string;
  goal?: string;
  subject?: string;
  target?: TargetLevel;
  durationDays?: number;
  timeZone?: string;
  studyDays?: number[];
  studyTimes?: TimeWindow[];
  minutesPerDay?: number;
  breakMinutes?: number;
  maxSessionMinutes?: number;
  criteria?: Partial<MasteryCriteria>;
  addModules?: { stageId?: string; newStage?: { title: string; description?: string; milestone?: string }; title: string; description?: string; topics: TopicInput[] }[];
  addTopics?: { moduleId: string; topics: TopicInput[] }[];
  reschedule?: { sessionId: string; date: string; startMinute: number }[];
  lessons?: { nodeId: string; body: string; keyPoints?: string[] }[];
  exercises?: ExerciseBatch;
  replan?: boolean;
};

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const nextPosition = (nodes: PathNode[], parentId: string | null) =>
  nodes.filter((n) => (n.parentId ?? null) === parentId && n.kind !== 'milestone').reduce((max, n) => Math.max(max, n.position), -1) + 1;

export async function updatePath(db: Db, caller: Caller, req: UpdateRequest, links: Links, now: Date = new Date()) {
  const at = now.toISOString();
  const timeZone = await resolveTimeZone(db, caller.userId, req.timeZone);
  const local = localNow(timeZone ?? 'UTC', now);
  const changes: string[] = [];
  const warnings: string[] = [];

  const outcome = await inTransaction(db, caller.userId, async (tx) => {
    const state = await loadPath(tx, caller.userId, req.pathId);
    const writes: Write[] = [];
    const pathRow: RowData = { ...state.row };
    let nodes = [...state.nodes];
    let sessionRows = [...state.sessionRows];
    let timingChanged = false;
    let roadmapChanged = false;

    // The path itself.
    if (req.title) pathRow.title = req.title.slice(0, 200);
    if (req.goal) pathRow.goal = req.goal.slice(0, 4000);
    if (req.subject !== undefined) pathRow.subject = req.subject.slice(0, 200);
    if (req.target) pathRow.target = req.target;
    if (req.title || req.goal || req.subject !== undefined || req.target) changes.push('Updated the path\'s details.');
    if (req.durationDays) {
      const start = state.path.startDate ?? local.day;
      pathRow.end_date = dayKey(addDays(fromDayKey(start), req.durationDays - 1));
      changes.push(`Target end date is now ${pathRow.end_date as string}.`);
      timingChanged = true;
    }
    if (req.studyDays || req.studyTimes || req.minutesPerDay || req.breakMinutes !== undefined || req.maxSessionMinutes) {
      const { availability, notes } = resolveAvailability(req, state.path.availability);
      pathRow.availability = JSON.stringify(availability);
      warnings.push(...notes);
      changes.push('Updated the study days and times.');
      timingChanged = true;
    }

    // New modules and topics.
    const added: PathNode[] = [];
    const addedRows = new Map<string, RowData>();
    const make = (list: NewNode[]) => {
      for (const row of nodeRows(state.path.id, list, at)) {
        addedRows.set(row.id, row);
        added.push(toNode(row));
      }
    };
    const keyToId = new Map<string, string>();
    const addTopics = (moduleId: string, topics: TopicInput[], criteria: MasteryCriteria | undefined) => {
      let position = nextPosition([...nodes, ...added], moduleId);
      const made: NewNode[] = topics.map((t) => {
        const id = randomUUID();
        if (t.key) keyToId.set(t.key, id);
        return {
          id,
          parentId: moduleId,
          kind: t.kind,
          position: position++,
          title: t.title,
          description: t.description,
          objectives: t.objectives,
          prereqIds: [],
          details: { material: t.material ?? [], activities: t.activities ?? [] },
          criteria,
          estMinutes: Math.min(480, Math.max(10, Math.round(t.minutes))),
          difficulty: t.difficulty ?? 'medium',
          origin: 'ai',
        };
      });
      make(made);
      return topics.map((t, i) => ({ input: t, id: made[i].id! }));
    };
    const pending: { input: TopicInput; id: string }[] = [];
    const existingCriteria = nodes.find((n) => n.kind === 'topic')?.criteria;
    const criteria = req.criteria ? { ...(existingCriteria ?? {}), ...req.criteria } as MasteryCriteria : existingCriteria;

    for (const m of req.addModules ?? []) {
      let stageId = m.stageId;
      if (stageId) {
        if (!nodes.some((n) => n.id === stageId && n.kind === 'stage')) throw new ToolError(`No stage with id ${stageId} in this path.`);
      } else {
        if (!m.newStage) throw new ToolError('Each module in add_modules needs stage_id (an existing stage) or new_stage.');
        stageId = randomUUID();
        const stageNodes: NewNode[] = [{ id: stageId, kind: 'stage', position: nextPosition([...nodes, ...added], null), title: m.newStage.title, description: m.newStage.description }];
        if (m.newStage.milestone) stageNodes.push({ parentId: stageId, kind: 'milestone', position: 1, title: m.newStage.milestone });
        make(stageNodes);
      }
      const moduleId = randomUUID();
      const position = nextPosition([...nodes, ...added], stageId);
      make([{ id: moduleId, parentId: stageId, kind: 'module', position, title: m.title, description: m.description }]);
      // Keep the stage's milestone last.
      for (const milestone of [...nodes, ...added].filter((n) => n.parentId === stageId && n.kind === 'milestone' && n.position <= position)) {
        milestone.position = position + 1;
        const fresh = addedRows.get(milestone.id);
        if (fresh) fresh.position = position + 1;
        const stored = state.nodeRows.find((r) => r.id === milestone.id);
        if (stored) writes.push({ table: 'path_nodes', row: { ...stored, position: position + 1, updated_at: at } });
      }
      pending.push(...addTopics(moduleId, m.topics, criteria));
      changes.push(`Added the module "${m.title}" with ${m.topics.length} topic(s).`);
    }
    for (const t of req.addTopics ?? []) {
      if (!nodes.some((n) => n.id === t.moduleId && n.kind === 'module')) throw new ToolError(`No module with id ${t.moduleId} in this path.`);
      pending.push(...addTopics(t.moduleId, t.topics, criteria));
      changes.push(`Added ${t.topics.length} topic(s) to "${nodes.find((n) => n.id === t.moduleId)!.title}".`);
    }

    if (added.length > 0) {
      roadmapChanged = true;
      // Prerequisites: an existing topic's id, a key from this call, or a title; each must come earlier.
      const all = [...nodes, ...added];
      const order = new Map(inOrder(buildTree(all)).map((n, i) => [n.id, i]));
      const byTitle = new Map(all.filter((n) => n.kind === 'topic' || n.kind === 'project').map((n) => [plain(n.title), n.id]));
      let droppedLinks = 0;
      for (const { input, id } of pending) {
        const node = added.find((n) => n.id === id)!;
        const wanted = (input.prerequisites ?? []).map((p) => (all.some((n) => n.id === p) ? p : (keyToId.get(p) ?? byTitle.get(plain(p)) ?? null)));
        const kept = [...new Set(wanted.filter((p): p is string => p !== null && p !== id && (order.get(p) ?? Infinity) < (order.get(id) ?? -1)))];
        droppedLinks += (input.prerequisites ?? []).length - kept.length;
        node.prereqIds = kept;
        addedRows.get(id)!.prereq_ids = JSON.stringify(kept);
      }
      if (droppedLinks > 0) warnings.push(`${droppedLinks} prerequisite link(s) were dropped: unknown, or not earlier in the roadmap.`);
      for (const row of addedRows.values()) writes.push({ table: 'path_nodes', row });
      nodes = all;
    }

    // Sessions the student wants at another time: planned ones only, not in the past, not overlapping.
    if (req.reschedule?.length) {
      const others = await otherActiveSessions(tx, caller.userId, state.path.id);
      for (const move of req.reschedule) {
        const row = sessionRows.find((r) => r.id === move.sessionId);
        if (!row) throw new ToolError(`No session with id ${move.sessionId} in this path. get_learning_progress lists upcoming sessions.`);
        const session = toSession(row);
        if (session.status !== 'planned') throw new ToolError(`Session ${move.sessionId} is ${session.status}; only planned sessions can be moved.`);
        if (move.date < local.day || (move.date === local.day && move.startMinute < local.minute)) {
          throw new ToolError(`${move.date} ${clock(move.startMinute)} is in the past for the student.`);
        }
        const target = { day: move.date, startMinute: move.startMinute, minutes: session.minutes };
        const live = [...sessionRows.map(toSession), ...others].filter((s) => s.id !== session.id && (s.status === 'planned' || s.status === 'done'));
        const conflict = live.find((s) => overlaps(target, s));
        if (conflict) {
          throw new ToolError(`Moving it to ${move.date} ${clock(move.startMinute)} would overlap a session at ${clock(conflict.startMinute)}–${clock(conflict.startMinute + conflict.minutes)}. Pick another time.`);
        }
        const moved = { ...row, day: move.date, start_minute: move.startMinute, edited: 1, updated_at: at };
        sessionRows = sessionRows.map((r) => (r.id === row.id ? moved : r));
        writes.push({ table: 'path_sessions', row: moved });
        changes.push(`Moved a ${session.kind} session to ${move.date} ${clock(move.startMinute)}.`);
      }
    }

    // Lessons: a note per topic in the path's lessons folder, with its key points as a tab.
    if (req.lessons?.length) {
      const folders = (await liveData(tx, caller.userId, 'folders')) as FolderRow[];
      const folder = pathFolder(folders, state.path.folderId, String(pathRow.title), at, caller.appName);
      writes.push(...folder.rows);
      if (folder.id !== state.path.folderId) pathRow.folder_id = folder.id;
      for (const lesson of req.lessons) {
        const node = nodes.find((n) => n.id === lesson.nodeId && (n.kind === 'topic' || n.kind === 'project'));
        if (!node) throw new ToolError(`No topic with id ${lesson.nodeId} in this path.`);
        const existing = node.noteId ? await liveDataById(tx, caller.userId, 'notes', node.noteId) : null;
        const keyPoints = (lesson.keyPoints ?? []).map((k) => `- ${k.trim()}`).join('\n');
        let noteId: string;
        if (existing) {
          noteId = existing.id;
          writes.push({ table: 'notes', row: { ...existing, ...noteRow(folder.id, node.title, lesson.body, caller.appName, at), id: noteId, folder_id: existing.folder_id, created_at: existing.created_at } });
        } else {
          const note = noteRow(folder.id, node.title, lesson.body, caller.appName, at);
          noteId = note.id;
          writes.push({ table: 'notes', row: note });
          const stored = state.nodeRows.find((r) => r.id === node.id);
          const nodeRow = stored ?? addedRows.get(node.id);
          if (nodeRow) writes.push({ table: 'path_nodes', row: { ...nodeRow, note_id: noteId, updated_at: at } });
        }
        if (keyPoints) {
          const tabs = await liveData(tx, caller.userId, 'note_tabs', { column: 'note_id', value: noteId });
          const tab = tabs.find((t) => t.kind === 'key_points');
          writes.push({
            table: 'note_tabs',
            row: tab
              ? { ...tab, body: keyPoints, updated_at: at }
              : { id: randomUUID(), note_id: noteId, kind: 'key_points', title: 'Key points', body: keyPoints, position: tabs.length, created_by: caller.appName, created_at: at, updated_at: at, deleted_at: null },
          });
        }
        changes.push(`${existing ? 'Rewrote' : 'Added'} the lesson for "${node.title}".`);
      }
    }

    // Exercises, checked as create_learning_exercises checks them.
    let exercises: Awaited<ReturnType<typeof exerciseWrites>> | null = null;
    if (req.exercises?.length) {
      exercises = await exerciseWrites(tx, caller.userId, { ...state, nodes }, req.exercises, at);
      writes.push(...exercises.writes);
      if (exercises.saved.length) changes.push(`Added ${exercises.saved.length} exercise(s).`);
    }

    // The calendar made again for an active path whose roadmap or timing changed.
    const replan = req.replan ?? (timingChanged || roadmapChanged);
    let calendar: ReturnType<typeof planCalendar> | null = null;
    if (replan && state.path.status === 'active') {
      if (!timeZone) throw new ToolError('The student\'s time zone is needed to plan their calendar again. Pass time_zone (e.g. "Asia/Kolkata").');
      calendar = planCalendar({
        pathId: state.path.id,
        availability: tidyAvailability(parseJson(pathRow.availability, {})),
        practiceShare: state.path.preferences.practiceShare,
        endDate: (pathRow.end_date as string | null) ?? null,
        nodes,
        sessionRows,
        sessions: sessionRows.map(toSession),
        others: await otherActiveSessions(tx, caller.userId, state.path.id),
        today: local.day,
        nowMinute: local.minute,
        startDay: state.path.startDate ?? undefined,
        at,
      });
      writes.push(...calendar.writes.map((row) => ({ table: 'path_sessions' as const, row })));
      changes.push(`Planned the calendar again: ${calendar.added.length} session(s) to come${calendar.late ? ', finishing after the target end date' : ''}.`);
    } else if (replan && (timingChanged || roadmapChanged)) {
      warnings.push(`The path is ${state.path.status}, so its calendar was not planned again. create_learning_schedule plans it and starts the path.`);
    }

    if (JSON.stringify(pathRow) !== JSON.stringify(state.row)) writes.push({ table: 'learning_paths', row: { ...pathRow, updated_at: at } });
    if (writes.length === 0) throw new ToolError('Nothing to change: give at least one change.');
    await writeRows(tx, caller.userId, writes, at);
    return { exercises, calendar };
  });

  return {
    ...(await savedSummary(db, caller.userId, req.pathId, links)),
    changes,
    warnings,
    ...(outcome.exercises ? { exercisesLeftOut: outcome.exercises.dropped, exercisesAlreadyThere: outcome.exercises.duplicates } : {}),
    ...(outcome.calendar ? { calendar: { sessionsPlanned: outcome.calendar.added.length, lastStudyDay: outcome.calendar.lastDay, finishesLate: outcome.calendar.late } } : {}),
    completedProgressKept: true,
  };
}
