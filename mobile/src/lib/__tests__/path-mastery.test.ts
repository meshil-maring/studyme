import { recommendations, type Recommendation } from '@/lib/path-adapt';
import { pathMastery, topicMastery, type TopicEvidence } from '@/lib/path-mastery';
import { tidyCriteria, type ExerciseAttempt, type PathExercise, type PathNode, type PathSession } from '@/lib/paths';
import type { QuizAttempt, QuizResponse } from '@/lib/quiz';

const NOW = new Date('2026-12-20T12:00:00Z');

const node = (id: string, extra: Partial<PathNode> = {}): PathNode => ({
  id,
  pathId: 'p',
  parentId: null,
  kind: 'topic',
  position: 0,
  title: id.toUpperCase(),
  description: '',
  objectives: [],
  prereqIds: [],
  details: { material: [], activities: [] },
  criteria: tidyCriteria({}),
  estMinutes: 60,
  difficulty: 'medium',
  state: 'in_progress',
  noteId: `note-${id}`,
  origin: 'ai',
  startedAt: null,
  completedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...extra,
});

let n = 0;
/** A full quiz attempt on 'q1' scoring `percent`, on `day`. Questions marked right or wrong by `marks`. */
const quiz = (percent: number, day: string, marks?: QuizResponse['mark'][], mode: QuizAttempt['mode'] = 'all'): QuizAttempt => ({
  id: `qa${++n}`,
  quizId: 'q1',
  mode,
  responses: (marks ?? []).map((mark, i) => ({ questionId: `x${i}`, given: null, mark })),
  score: percent,
  total: 100,
  startedAt: `${day}T10:00:00.000Z`,
  finishedAt: `${day}T10:10:00.000Z`,
});

const exercise = (id: string, kind: PathExercise['kind'] = 'coding', extra: Partial<PathExercise> = {}): PathExercise => ({
  id,
  pathId: 'p',
  nodeId: 'a',
  kind,
  title: `Exercise ${id}`,
  prompt: '',
  language: 'python',
  spec: { verified: true },
  difficulty: 'medium',
  position: 0,
  origin: 'ai',
  createdAt: '',
  updatedAt: '',
  ...extra,
});

const attempt = (exerciseId: string, passed: boolean, day: string, extra: Partial<ExerciseAttempt> = {}): ExerciseAttempt => ({
  id: `ea${++n}`,
  exerciseId,
  pathId: 'p',
  nodeId: 'a',
  submission: '',
  result: {},
  score: passed ? 1 : 0,
  passed,
  hintsUsed: 0,
  solutionSeen: false,
  seconds: 0,
  createdAt: `${day}T11:00:00.000Z`,
  ...extra,
});

const evidence = (extra: Partial<TopicEvidence> = {}): TopicEvidence => ({
  node: node('a'),
  quizzes: [{ id: 'q1', questions: [{ id: 'x0', question: 'What does range(3) give?' }, { id: 'x1', question: 'What ends a while loop?' }] }],
  quizAttempts: [],
  exercises: [exercise('e1')],
  attempts: [],
  sessions: [],
  reviews: [],
  ...extra,
});

describe('mastery', () => {
  it('never counts opening a lesson: a topic that was only read is learning, not passed', () => {
    const m = topicMastery(evidence(), NOW);
    expect(m.level).toBe('learning');
    expect(m.missing).toEqual(['Score 80% or more on the topic quiz', 'Solve the exercise on your own (0 of 1 done)']);
    expect(topicMastery(evidence({ node: node('a', { state: 'not_started' }) }), NOW).level).toBe('not_started');
  });

  it('needs both the quiz and the exercises to pass', () => {
    expect(topicMastery(evidence({ quizAttempts: [quiz(85, '2026-12-10')] }), NOW).level).toBe('learning');
    expect(topicMastery(evidence({ attempts: [attempt('e1', true, '2026-12-10')] }), NOW).level).toBe('learning');
    const m = topicMastery(evidence({ quizAttempts: [quiz(85, '2026-12-10')], attempts: [attempt('e1', true, '2026-12-11')] }), NOW);
    expect(m.level).toBe('passed');
    // The revision check counts from when the last criterion was met.
    expect(m.revision).toEqual({ needed: true, dueDay: '2026-12-14', done: false, by: null });
    expect(m.missing).toEqual(["Revise it now: a quiz or the topic's cards at 70% or more"]);
  });

  it('is mastered when still known at the revision check, by a quiz or by the cards', () => {
    const base = { attempts: [attempt('e1', true, '2026-12-10')] };
    const byQuiz = topicMastery(evidence({ ...base, quizAttempts: [quiz(85, '2026-12-10'), quiz(75, '2026-12-15')] }), NOW);
    expect(byQuiz).toMatchObject({ level: 'mastered', revision: { done: true, by: 'quiz' }, missing: [] });

    const good = Array.from({ length: 5 }, () => ({ day: '2026-12-16', rating: 'ok' as const }));
    expect(topicMastery(evidence({ ...base, quizAttempts: [quiz(85, '2026-12-10')], reviews: good }), NOW).revision.by).toBe('cards');
    // Reviews before the check is due don't count, and neither do too few.
    const early = good.map((r) => ({ ...r, day: '2026-12-11' }));
    expect(topicMastery(evidence({ ...base, quizAttempts: [quiz(85, '2026-12-10')], reviews: early }), NOW).level).toBe('passed');
    expect(topicMastery(evidence({ ...base, quizAttempts: [quiz(85, '2026-12-10')], reviews: good.slice(0, 4) }), NOW).level).toBe('passed');
  });

  it("doesn't count an exercise solved after looking at the solution", () => {
    const m = topicMastery(
      evidence({
        quizAttempts: [quiz(85, '2026-12-10')],
        attempts: [attempt('e1', false, '2026-12-10'), attempt('e1', true, '2026-12-11', { solutionSeen: true })],
      }),
      NOW,
    );
    expect(m.level).toBe('struggling');
    expect(m.signals).toContain('needed_solution');
    expect(m.exercises.solved).toBe(0);
  });

  it('spots a student who is struggling, and says with what', () => {
    const m = topicMastery(
      evidence({
        quizAttempts: [quiz(55, '2026-12-10', ['wrong', 'correct']), quiz(50, '2026-12-12', ['wrong', 'wrong']), quiz(40, '2026-12-13', ['wrong', 'correct'], 'wrong')],
        attempts: [attempt('e1', false, '2026-12-10'), attempt('e1', false, '2026-12-11'), attempt('e1', false, '2026-12-12')],
        reviews: [...Array(4).fill({ day: '2026-12-12', rating: 'hard' }), { day: '2026-12-12', rating: 'ok' }],
      }),
      NOW,
    );
    expect(m.level).toBe('struggling');
    expect(m.signals).toEqual(expect.arrayContaining(['low_quiz', 'no_improvement', 'repeated_mistakes', 'stuck_exercise', 'hard_cards']));
    expect(m.mistakes).toEqual([
      { question: 'What does range(3) give?', times: 3 },
    ]);
    expect(m.stuck).toEqual(['Exercise e1']);
    expect(m.quiz).toMatchObject({ attempts: 2, first: 55, latest: 50, best: 55 });
  });

  it('spots strong results', () => {
    const m = topicMastery(evidence({ quizAttempts: [quiz(95, '2026-12-10')], attempts: [attempt('e1', true, '2026-12-10')] }), NOW);
    expect(m.signals).toEqual(['strong_quiz', 'first_try']);
    const withHint = topicMastery(evidence({ quizAttempts: [quiz(95, '2026-12-10')], attempts: [attempt('e1', true, '2026-12-10', { hintsUsed: 1 })] }), NOW);
    expect(withHint.signals).toEqual(['strong_quiz']);
  });

  it("doesn't require coding exercises the app couldn't check by running", () => {
    const m = topicMastery(
      evidence({ exercises: [exercise('j', 'coding', { language: 'java', spec: { verified: false } }), exercise('m', 'mcq')], quizAttempts: [quiz(85, '2026-12-10')], attempts: [attempt('m', true, '2026-12-10', { exerciseId: 'm' })] }),
      NOW,
    );
    expect(m.exercises.required).toBe(0);
    expect(m.level).toBe('passed');
  });

  it('marks a project by its project work, with no quiz or revision', () => {
    const project = node('p', { kind: 'project' });
    const m = topicMastery(evidence({ node: project, exercises: [exercise('pj', 'project')], attempts: [attempt('pj', true, '2026-12-10')] }), NOW);
    expect(m).toMatchObject({ level: 'mastered', revision: { needed: false } });
  });

  it('counts mastery for a path, leaving skipped topics out', () => {
    const done = { quizAttempts: [quiz(85, '2026-12-01'), quiz(80, '2026-12-10')], attempts: [attempt('e1', true, '2026-12-01')] };
    const result = pathMastery([evidence({ ...done }), evidence({ node: node('b') }), evidence({ node: node('c', { state: 'skipped' }) })], NOW);
    expect(result.counts).toMatchObject({ mastered: 1, learning: 1 });
    expect(result.masteredPercent).toBe(50);
  });
});

describe('recommendations', () => {
  const planned = (nodeId: string | null, kind: PathSession['kind'], day: string, status: PathSession['status'] = 'planned'): PathSession => ({
    id: `s${++n}`,
    pathId: 'p',
    nodeId,
    kind,
    day,
    startMinute: 1080,
    minutes: 30,
    status,
    replacesId: null,
    edited: false,
    seconds: 0,
    doneAt: null,
    createdAt: '',
    updatedAt: '',
  });
  const today = '2026-12-20';
  const struggling = evidence({
    quizAttempts: [quiz(50, '2026-12-10', ['wrong']), quiz(45, '2026-12-12', ['wrong'])],
    attempts: [1, 2, 3].map((d) => attempt('e1', false, `2026-12-1${d}`)),
  });
  const next = node('b', { prereqIds: ['a'], state: 'not_started', noteId: null });
  const run = (ev: TopicEvidence[], extra: { sessions?: PathSession[]; decisions?: Map<string, 'accepted' | 'dismissed'>; hard?: number } = {}) =>
    recommendations({
      items: ev.map((e) => e.node),
      mastery: pathMastery(ev, NOW).topics,
      sessions: extra.sessions ?? [],
      decisions: extra.decisions ?? new Map(),
      hardExercises: new Map([['a', extra.hard ?? 0]]),
      today,
    });
  const types = (recs: Recommendation[]) => recs.map((r) => `${r.type}:${r.nodeId}`);

  it('helps a struggling student: practice on the mistakes, a simpler lesson, revision, and a recap before the next topic', () => {
    const recs = run([struggling, evidence({ node: next })]);
    expect(types(recs)).toEqual(['extra_practice:a', 'explain_simpler:a', 'schedule_revision:a', 'ease_next:b']);
    const practice = recs[0];
    expect(practice.focus).toContain('Answered wrong 2 times: "What does range(3) give?"');
    expect(practice.focus).toContain('Could not solve the exercise "Exercise e1"');
    expect(recs[1].reason).toBe('Best quiz score 50% (target 80%); no better after 2 quizzes');
  });

  it("doesn't offer revision when one is already coming soon", () => {
    expect(types(run([struggling], { sessions: [planned('a', 'revision', '2026-12-21')] }))).not.toContain('schedule_revision:a');
  });

  it('keeps a dismissed recommendation away until there are new results', () => {
    const first = run([struggling]);
    const decisions = new Map(first.map((r) => [r.key, 'dismissed' as const]));
    expect(run([struggling], { decisions })).toEqual([]);
    const more = { ...struggling, quizAttempts: [...struggling.quizAttempts, quiz(50, '2026-12-14', ['wrong'])] };
    expect(run([more], { decisions }).length).toBeGreaterThan(0);
  });

  it('lets a strong student move on and go further', () => {
    const strong = evidence({ quizAttempts: [quiz(95, '2026-12-18')], attempts: [attempt('e1', true, '2026-12-18')] });
    const sessions = [planned('a', 'practice', '2026-12-22'), planned('a', 'revision', '2026-12-23')];
    expect(types(run([strong], { sessions }))).toEqual(['skip_ahead:a', 'go_deeper:a']);
    expect(types(run([strong], { sessions, hard: 2 }))).toEqual(['skip_ahead:a']);
  });

  it('trims revision once a topic is mastered', () => {
    const mastered = evidence({ node: node('a', { state: 'completed' }), quizAttempts: [quiz(85, '2026-12-01'), quiz(80, '2026-12-10')], attempts: [attempt('e1', true, '2026-12-01', { hintsUsed: 1 })] });
    const sessions = [planned('a', 'revision', '2026-12-22'), planned('a', 'revision', '2026-12-27')];
    expect(types(run([mastered], { sessions }))).toEqual(['trim_revision:a']);
  });

  it('asks for evidence when the work is done but nothing shows it was learned', () => {
    const done = evidence({ node: node('a', { state: 'completed' }) });
    expect(types(run([done]))).toEqual(['take_quiz:a', 'try_exercises:a']);
  });

  it('offers to plan again after several missed sessions', () => {
    const missed = ['2026-12-15', '2026-12-16', '2026-12-17'].map((d) => planned(null, 'learn', d, 'missed'));
    const recs = run([evidence({ node: node('a', { state: 'not_started' }), exercises: [] })], { sessions: missed });
    expect(recs).toEqual([expect.objectContaining({ type: 'catch_up', nodeId: null, reason: '3 sessions missed in the last 2 weeks' })]);
  });
});
