import { checkExercises, EXERCISE_KINDS, type CheckedExercise } from '../ai/path-actions.ts';
import type { Db } from '../db/client.ts';
import { RUNNABLE_LANGUAGES, type Difficulty, type PathExercise } from './model.ts';
import { exerciseRow } from './rows.ts';
import { inTransaction, loadExercises, loadPath, ToolError, writeRows, type PathState, type Tx, type Write } from './store.ts';
import type { Caller } from './service.ts';

// Practice for a path's topics, written by the AI app and checked by the same rules as the in-app
// AI's exercises (checkExercises in src/ai/path-actions.ts). Coding exercises in a language the
// app runs (JavaScript, Python) are saved unchecked: the app runs each one's solution against its
// tests before the student sees it, and drops it if they fail (mobile lib/path-practice.ts). Other
// languages are marked as checked by AI review only, as the app does.

export type ExerciseBatch = { nodeId: string; exercises: unknown[] }[];

/** Most exercises saved in one call. */
export const MAX_EXERCISES_PER_CALL = 100;

const DIFFICULTIES = ['easy', 'medium', 'hard'] as const;
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const RULES: Record<string, string> = {
  mcq: 'a multiple-choice question needs exactly 4 different options and `answer` (0-3)',
  coding:
    'a coding exercise needs `entry` (the function name), `solution`, and at least 3 tests whose input calls entry(...) ' +
    "and whose expected value is JSON text; its language must be the path's programming language; the solution must not be in the prompt or starter code",
  problem: 'needs at least 2 rubric points',
  assignment: 'needs at least 2 rubric points',
  mini_project: 'needs at least 2 rubric points',
  project: 'needs at least 2 rubric points',
};

function reasonFor(raw: unknown): string {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  if (!(EXERCISE_KINDS as readonly string[]).includes(r.kind as string)) return `kind must be one of ${EXERCISE_KINDS.join(', ')}`;
  if (typeof r.title !== 'string' || !r.title.trim() || typeof r.prompt !== 'string' || !r.prompt.trim()) return 'needs a title and a prompt';
  return RULES[r.kind as string];
}

const runnable = (language: string | null) => Boolean(language && (RUNNABLE_LANGUAGES as readonly string[]).includes(language));

/** The checked exercises' rows for some topics of a loaded path. */
export async function exerciseWrites(tx: Tx, userId: string, state: PathState, batches: ExerciseBatch, at: string) {
  const total = batches.reduce((n, b) => n + b.exercises.length, 0);
  if (total > MAX_EXERCISES_PER_CALL) throw new ToolError(`At most ${MAX_EXERCISES_PER_CALL} exercises at once; send the rest in another call.`);
  const { exercises: existing } = await loadExercises(tx, userId, state.path.id);
  const writes: Write[] = [];
  const saved: { exerciseId: string; topic: string; kind: string; title: string; checkedBy: string }[] = [];
  const dropped: { topicId: string; index: number; title: string; reason: string }[] = [];
  const duplicates: string[] = [];

  for (const batch of batches) {
    const node = state.nodes.find((n) => n.id === batch.nodeId);
    if (!node || (node.kind !== 'topic' && node.kind !== 'project')) {
      throw new ToolError(`No topic or project with id ${batch.nodeId} in this path. get_learning_progress lists the topic ids.`);
    }
    const mine = existing.filter((x) => x.nodeId === node.id);
    const titles = new Set(mine.map((x) => plain(x.title)));
    let position = mine.reduce((max, x) => Math.max(max, x.position), -1) + 1;

    batch.exercises.forEach((raw, index) => {
      const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
      const difficulty: Difficulty = (DIFFICULTIES as readonly string[]).includes(r.difficulty as string) ? (r.difficulty as Difficulty) : node.difficulty;
      const [checked]: CheckedExercise[] = checkExercises([raw], EXERCISE_KINDS, state.path.preferences.codeLanguage, difficulty).exercises;
      const title = typeof r.title === 'string' ? r.title.trim() : '';
      if (!checked) {
        dropped.push({ topicId: node.id, index, title, reason: reasonFor(raw) });
        return;
      }
      // Sending the same exercises twice doesn't make copies.
      if (titles.has(plain(checked.title))) {
        duplicates.push(checked.title);
        return;
      }
      titles.add(plain(checked.title));
      const spec = { ...checked.spec };
      let checkedBy = 'its kind\'s rules';
      if (checked.kind === 'coding') {
        if (runnable(checked.language)) checkedBy = 'the app, by running the solution against the tests before the student sees it';
        else {
          Object.assign(spec, { verified: false });
          checkedBy = 'AI review only (the app cannot run this language)';
        }
      }
      const row = exerciseRow(state.path.id, node.id, { ...checked, spec }, position++, at);
      writes.push({ table: 'path_exercises', row });
      saved.push({ exerciseId: row.id, topic: node.title, kind: checked.kind, title: checked.title, checkedBy });
    });
  }
  return { writes, saved, dropped, duplicates };
}

export async function createExercises(db: Db, caller: Caller, pathId: string, batches: ExerciseBatch, now: Date = new Date()) {
  const at = now.toISOString();
  const result = await inTransaction(db, caller.userId, async (tx) => {
    const state = await loadPath(tx, caller.userId, pathId);
    const made = await exerciseWrites(tx, caller.userId, state, batches, at);
    await writeRows(tx, caller.userId, made.writes, at);
    // Read back what is now stored for these topics.
    const ids = new Set(batches.map((b) => b.nodeId));
    const stored = (await loadExercises(tx, caller.userId, pathId)).exercises.filter((x: PathExercise) => ids.has(x.nodeId));
    return { ...made, stored };
  });
  return {
    pathId,
    saved: result.saved,
    alreadyThere: result.duplicates,
    leftOut: result.dropped,
    exercisesNowOnTheseTopics: result.stored.length,
    note:
      result.dropped.length > 0
        ? 'Some exercises did not pass the checks and were not saved; fix them as each reason says and send them again.'
        : 'Saved. They appear in the topic\'s Practice screen in StudyMe after the app syncs.',
  };
}
