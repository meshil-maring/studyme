// Turning a goal into a roadmap: what the app asks the AI for (path_plan, backend
// src/ai/path-actions.ts), how the checked answer becomes roadmap rows, and the order rules the
// roadmap must keep when the student edits it.
import { randomUUID } from 'expo-crypto';

import type { NewNode } from '@/data/paths';

import { daysBetween, fromDayKey } from './dates';
import { inOrder, buildTree, windowsTotal, type Availability, type Level, type PathNode, type TargetLevel } from './paths';
import type { Difficulty } from './quiz';

// --- the AI's plan (as the server checked it) -------------------------------------------------

export type PlanTopic = {
  key: string;
  kind: 'topic' | 'project';
  title: string;
  description: string;
  objectives: string[];
  prerequisites: string[];
  minutes: number;
  difficulty: Difficulty;
  material: string[];
  activities: string[];
};
export type PlanModule = { title: string; description: string; topics: PlanTopic[] };
export type PlanStage = { title: string; description: string; milestone: string; modules: PlanModule[] };
export type PathPlan = {
  title: string;
  summary: string;
  language: string | null;
  stages: PlanStage[];
  fixes: { droppedTopics: number; droppedPrereqs: number; reordered: number };
};

export type PlanRequest = {
  goal: string;
  subject?: string;
  level: Level;
  target: TargetLevel;
  weeks?: number;
  minutesPerWeek: number;
  style?: string;
  syllabus?: string;
  instructions?: string;
};

/** Most syllabus or notes text sent with a plan (the server allows 60,000). */
export const SYLLABUS_CHARS = 55_000;

// --- what the student picks when planning (with StudyMe AI, or a prompt for ChatGPT or Claude) ---

export const LEVEL_CHOICES: { value: Level; label: string; hint: string }[] = [
  { value: 'beginner', label: 'New to it', hint: 'Starting from zero' },
  { value: 'intermediate', label: 'Know the basics', hint: 'Tried it a little' },
  { value: 'advanced', label: 'Experienced', hint: 'Use it already' },
];
export const TARGET_CHOICES: { value: TargetLevel; label: string; hint: string }[] = [
  { value: 'intermediate', label: 'Solid basics', hint: 'Understand the core' },
  { value: 'advanced', label: 'Confident', hint: 'Build things alone' },
  { value: 'expert', label: 'Expert', hint: 'Advanced, in depth' },
];
/** How long a path should take, in weeks; 0 = the AI suggests. */
export const DURATION_CHOICES: { value: number; label: string }[] = [
  { value: 0, label: 'AI suggests' },
  { value: 4, label: '1 month' },
  { value: 8, label: '2 months' },
  { value: 13, label: '3 months' },
  { value: 26, label: '6 months' },
];
/** Share of each topic's time spent practising. */
export const PRACTICE_CHOICES: { value: number; label: string; hint: string }[] = [
  { value: 0.4, label: 'Lighter', hint: 'More reading, some practice' },
  { value: 0.5, label: 'Balanced', hint: 'Half learning, half practice' },
  { value: 0.65, label: 'Hands-on', hint: 'Mostly exercises and projects' },
];
/** Ways of learning to tap; sent to the AI as the student's learning style. */
export const LEARNING_STYLES = ['Examples first', 'Step by step', 'Short explanations', 'Visual and diagrams', 'Real-world projects', 'Lots of practice'];

/** Study minutes in a week: the study days times the daily time, which must fit in the study times. */
export function minutesPerWeek(a: Availability): number {
  return a.days.length * Math.min(a.minutesPerDay, windowsTotal(a.windows));
}

/** Whole weeks from start to end (at least 1), or undefined with no end. */
export function weeksBetween(start: string, end: string | null | undefined): number | undefined {
  if (!end) return undefined;
  const days = daysBetween(fromDayKey(start), fromDayKey(end)) + 1;
  return Math.min(104, Math.max(1, Math.ceil(days / 7)));
}

/** What to send to path_plan for a path the student described. */
export function planRequest(input: {
  goal: string;
  subject?: string;
  level: Level;
  target: TargetLevel;
  availability: Availability;
  startDate: string;
  endDate?: string | null;
  style?: string;
  syllabus?: string;
  instructions?: string;
}): PlanRequest {
  const request: PlanRequest = {
    goal: input.goal.trim().slice(0, 2000),
    level: input.level,
    target: input.target,
    minutesPerWeek: Math.max(30, minutesPerWeek(input.availability)),
  };
  const weeks = weeksBetween(input.startDate, input.endDate);
  if (weeks) request.weeks = weeks;
  if (input.subject?.trim()) request.subject = input.subject.trim().slice(0, 200);
  if (input.style?.trim()) request.style = input.style.trim().slice(0, 500);
  if (input.syllabus?.trim()) request.syllabus = input.syllabus.trim().slice(0, SYLLABUS_CHARS);
  if (input.instructions?.trim()) request.instructions = input.instructions.trim().slice(0, 1000);
  return request;
}

/** Topics, projects and total minutes in a plan. */
export function planTotals(plan: PathPlan): { topics: number; projects: number; minutes: number } {
  const all = plan.stages.flatMap((s) => s.modules.flatMap((m) => m.topics));
  return {
    topics: all.filter((t) => t.kind === 'topic').length,
    projects: all.filter((t) => t.kind === 'project').length,
    minutes: all.reduce((sum, t) => sum + t.minutes, 0),
  };
}

/**
 * The plan as roadmap rows, ready for addNodes: each stage, its modules, their topics and projects,
 * and the stage's milestone last. Prerequisites point at the new rows' ids.
 */
export function planToNodes(plan: PathPlan, newId: () => string = randomUUID): NewNode[] {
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

// --- order rules for a saved roadmap ----------------------------------------------------------

export type OrderProblem =
  | { kind: 'missing'; nodeId: string; prereqId: string }
  | { kind: 'later'; nodeId: string; prereqId: string }
  | { kind: 'loop'; nodeIds: string[] };

/**
 * What is wrong with a roadmap's order, e.g. after the student moved or edited topics: a
 * prerequisite that no longer exists, one that now comes after the topic needing it, or topics
 * that need each other. An empty list means every topic can be studied in roadmap order.
 */
export function checkOrder(nodes: PathNode[]): OrderProblem[] {
  const ordered = inOrder(buildTree(nodes));
  const index = new Map(ordered.map((n, i) => [n.id, i]));
  const problems: OrderProblem[] = [];
  for (const node of ordered) {
    for (const p of node.prereqIds) {
      if (!index.has(p)) problems.push({ kind: 'missing', nodeId: node.id, prereqId: p });
      else if (index.get(p)! > index.get(node.id)!) problems.push({ kind: 'later', nodeId: node.id, prereqId: p });
    }
  }
  // Loops: depth-first search over prerequisite links.
  const state = new Map<string, 'visiting' | 'done'>();
  const byId = new Map(ordered.map((n) => [n.id, n]));
  const stack: string[] = [];
  const reported = new Set<string>();
  const visit = (id: string) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') {
      const loop = stack.slice(stack.indexOf(id));
      const key = [...loop].sort().join(',');
      if (!reported.has(key)) {
        reported.add(key);
        problems.push({ kind: 'loop', nodeIds: loop });
      }
      return;
    }
    state.set(id, 'visiting');
    stack.push(id);
    for (const p of byId.get(id)?.prereqIds ?? []) if (byId.has(p)) visit(p);
    stack.pop();
    state.set(id, 'done');
  };
  for (const node of ordered) visit(node.id);
  return problems;
}

/**
 * The prerequisites still in the way of starting a topic: ones neither completed nor skipped.
 * The student may still open it (they decide), but the app can say what usually comes first.
 */
export function blockedBy(node: PathNode, nodes: PathNode[]): PathNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return node.prereqIds.flatMap((p) => {
    const prereq = byId.get(p);
    return prereq && prereq.state !== 'completed' && prereq.state !== 'skipped' ? [prereq] : [];
  });
}

/**
 * The plan without one topic (the student removed it in the preview): no other topic needs it any
 * more, and a module or stage left empty goes too.
 */
export function removeTopic(plan: PathPlan, key: string): PathPlan {
  const stages = plan.stages
    .map((stage) => ({
      ...stage,
      modules: stage.modules
        .map((module) => ({
          ...module,
          topics: module.topics.filter((t) => t.key !== key).map((t) => ({ ...t, prerequisites: t.prerequisites.filter((p) => p !== key) })),
        }))
        .filter((module) => module.topics.length > 0),
    }))
    .filter((stage) => stage.modules.length > 0);
  return { ...plan, stages };
}
