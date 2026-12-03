import { randomUUID } from 'node:crypto';

import type { CheckedPlan } from '../ai/path-actions.ts';
import {
  DEFAULT_CRITERIA,
  stringList,
  tidyAvailability,
  tidyCriteria,
  tidyDetails,
  tidyPreferences,
  type Availability,
  type Difficulty,
  type ExerciseKind,
  type ExerciseSpec,
  type Level,
  type MasteryCriteria,
  type NodeKind,
  type NodeOrigin,
  type PathStatus,
  type Preferences,
  type SessionKind,
  type TargetLevel,
  type TopicDetails,
} from './model.ts';

// Rows for the app's learning path tables (mobile/src/data/db.ts v23), written exactly as the
// app's own data/paths.ts writes them, every column given, so a device that syncs them can't tell
// them from its own.

export type RowData = Record<string, unknown> & { id: string };

const clip = (text: string | undefined | null, max: number) => (text ?? '').trim().slice(0, max);
const minutes = (value: number | undefined, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(0, Math.round(value))) : 0;

export type NewPath = {
  id?: string;
  title: string;
  goal: string;
  subject?: string;
  level: Level;
  target: TargetLevel;
  availability: Partial<Availability>;
  preferences: Partial<Preferences>;
  status: PathStatus;
  startDate: string | null;
  endDate: string | null;
  folderId?: string | null;
  createdBy: string;
};

export function pathRow(input: NewPath, at: string): RowData {
  return {
    id: input.id ?? randomUUID(),
    title: clip(input.title, 200) || 'Learning path',
    goal: clip(input.goal, 4000),
    subject: clip(input.subject, 200),
    level: input.level,
    target: input.target,
    availability: JSON.stringify(tidyAvailability(input.availability)),
    preferences: JSON.stringify(tidyPreferences(input.preferences)),
    status: input.status,
    folder_id: input.folderId ?? null,
    deck_id: null,
    start_date: input.startDate,
    end_date: input.endDate,
    paused_at: null,
    created_by: input.createdBy,
    created_at: at,
    updated_at: at,
    deleted_at: null,
  };
}

export type NewNode = {
  id?: string;
  parentId?: string | null;
  kind: NodeKind;
  position?: number;
  title: string;
  description?: string;
  objectives?: string[];
  prereqIds?: string[];
  details?: Partial<TopicDetails>;
  criteria?: Partial<MasteryCriteria>;
  estMinutes?: number;
  difficulty?: Difficulty;
  origin?: NodeOrigin;
};

/** Like the app's addNodes: one row per node, ids made up where not given. */
export function nodeRows(pathId: string, nodes: NewNode[], at: string): RowData[] {
  return nodes.map((node, i) => ({
    id: node.id ?? randomUUID(),
    path_id: pathId,
    parent_id: node.parentId ?? null,
    kind: node.kind,
    position: node.position ?? i,
    title: clip(node.title, 200) || 'Untitled',
    description: clip(node.description, 4000),
    objectives: JSON.stringify(stringList(node.objectives, 20)),
    prereq_ids: JSON.stringify(stringList(node.prereqIds, 50)),
    details: JSON.stringify(tidyDetails(node.details ?? {})),
    criteria: JSON.stringify(tidyCriteria({ ...DEFAULT_CRITERIA, ...node.criteria })),
    est_minutes: minutes(node.estMinutes, 100 * 60),
    difficulty: node.difficulty ?? 'medium',
    state: 'not_started',
    note_id: null,
    origin: node.origin ?? 'ai',
    started_at: null,
    completed_at: null,
    created_at: at,
    updated_at: at,
    deleted_at: null,
  }));
}

export type NewSession = { nodeId: string | null; kind: SessionKind; day: string; startMinute: number; minutes: number; replacesId?: string | null };

export function sessionRow(pathId: string, s: NewSession, at: string): RowData {
  return {
    id: randomUUID(),
    path_id: pathId,
    node_id: s.nodeId ?? null,
    kind: s.kind,
    day: s.day,
    start_minute: minutes(s.startMinute, 24 * 60 - 1),
    minutes: minutes(s.minutes, 24 * 60),
    status: 'planned',
    replaces_id: s.replacesId ?? null,
    edited: 0,
    seconds: 0,
    done_at: null,
    created_at: at,
    updated_at: at,
    deleted_at: null,
  };
}

export type NewExercise = {
  kind: ExerciseKind;
  title: string;
  prompt: string;
  language: string | null;
  spec: ExerciseSpec;
  difficulty: Difficulty;
};

export function exerciseRow(pathId: string, nodeId: string, e: NewExercise, position: number, at: string): RowData {
  return {
    id: randomUUID(),
    path_id: pathId,
    node_id: nodeId,
    kind: e.kind,
    title: clip(e.title, 200) || 'Exercise',
    prompt: clip(e.prompt, 20_000),
    language: e.language ? e.language.toLowerCase() : null,
    spec: JSON.stringify(e.spec),
    difficulty: e.difficulty,
    position,
    origin: 'ai',
    created_at: at,
    updated_at: at,
    deleted_at: null,
  };
}

/**
 * PORTED from the app: mobile/src/lib/path-plan.ts planToNodes (test/path-parity.test.ts compares
 * them). The plan as roadmap rows: each stage, its modules, their topics and projects, and the
 * stage's milestone last. Prerequisites point at the new rows' ids.
 */
export function planToNodes(plan: Pick<CheckedPlan, 'stages'>, newId: () => string = randomUUID): NewNode[] {
  const nodes: NewNode[] = [];
  const idOf = new Map<string, string>();
  for (const topic of plan.stages.flatMap((s) => s.modules.flatMap((m) => m.topics))) idOf.set(topic.key, newId());

  plan.stages.forEach((stage, s) => {
    const stageId = newId();
    nodes.push({ id: stageId, kind: 'stage', position: s, title: stage.title, description: stage.description });
    stage.modules.forEach((module, m) => {
      const moduleId = newId();
      nodes.push({ id: moduleId, parentId: stageId, kind: 'module', position: m, title: module.title, description: module.description });
      module.topics.forEach((topic, t) => {
        nodes.push({
          id: idOf.get(topic.key),
          parentId: moduleId,
          kind: topic.kind,
          position: t,
          title: topic.title,
          description: topic.description,
          objectives: topic.objectives,
          prereqIds: topic.prerequisites.flatMap((p) => idOf.get(p) ?? []),
          details: { material: topic.material, activities: topic.activities },
          estMinutes: topic.minutes,
          difficulty: topic.difficulty,
        });
      });
    });
    if (stage.milestone) {
      nodes.push({ id: newId(), parentId: stageId, kind: 'milestone', position: stage.modules.length, title: stage.milestone });
    }
  });
  return nodes;
}
