import type { Db } from '../db/client.ts';
import { clock, dayIn, localNow } from './dates.ts';
import { pathMastery, percentOf, type QuizAttempt, type Rating, type TopicEvidence } from './mastery.ts';
import { buildTree, completion, inOrder, parseJson, studyItems, type PathNode } from './model.ts';
import { pathLinks, type Links } from './service.ts';
import { liveData, listPaths, loadAttempts, loadExercises, loadPath } from './store.ts';

// A path's progress for AI apps, measured the way the app measures it (mobile/src/data/path-adapt.ts
// loadPathEvidence + lib/path-mastery.ts): quizzes, exercises solved on the student's own, revision
// checks and the topic's flashcards. "Completed" (work done) and "mastered" (results show it) are
// reported apart, as in the app.

type QuizRow = { id: string; source?: string; questions?: string };
type AttemptRow = { quiz_id: string; mode?: string; responses?: string; score?: number; total?: number; started_at?: string; finished_at?: string };

/**
 * Seconds studied on each of the path's topics outside its sessions (lesson, quiz, exercises, cards): the
 * 'session' and 'reading' study events whose data names the path and no session, as the app counts them
 * (mobile/src/data/study-time.ts, pathTimeOutsideSessions). By topic id; time on no topic is left out.
 */
async function timeOutsideSessions(db: Db, userId: string, pathId: string): Promise<Map<string, number>> {
  const rows = (await Promise.all(['session', 'reading'].map((type) => liveData(db, userId, 'study_events', { column: 'type', value: type })))).flat();
  const byTopic = new Map<string, number>();
  for (const row of rows) {
    const data = parseJson<{ pathId?: unknown; nodeId?: unknown; sessionId?: unknown } | null>(row.data, null);
    if (!data || data.pathId !== pathId || data.sessionId || typeof data.nodeId !== 'string') continue;
    byTopic.set(data.nodeId, (byTopic.get(data.nodeId) ?? 0) + (Number(row.seconds) || 0));
  }
  return byTopic;
}

async function evidenceFor(db: Db, userId: string, pathId: string, nodes: PathNode[], sessions: Awaited<ReturnType<typeof loadPath>>['sessions']) {
  const [{ exercises }, attempts, quizRows, attemptRows, outside] = await Promise.all([
    loadExercises(db, userId, pathId),
    loadAttempts(db, userId, pathId),
    liveData(db, userId, 'quizzes') as Promise<QuizRow[]>,
    liveData(db, userId, 'quiz_attempts') as unknown as Promise<AttemptRow[]>,
    timeOutsideSessions(db, userId, pathId),
  ]);
  const items = studyItems(nodes);

  const quizzes = quizRows
    .map((q) => ({ id: q.id, source: parseJson<Record<string, unknown>>(q.source, {}), questions: parseJson<{ id: string; question: string }[]>(q.questions, []) }))
    .filter((q) => q.source.kind === 'path_topic' && q.source.pathId === pathId);
  const quizAttempts: QuizAttempt[] = attemptRows.map((a) => ({
    id: String((a as { id?: string }).id ?? ''),
    quizId: a.quiz_id,
    mode: a.mode === 'wrong' ? 'wrong' : 'all',
    responses: parseJson(a.responses, []),
    score: Number(a.score ?? 0),
    total: Number(a.total ?? 0),
    startedAt: a.started_at ?? '',
    finishedAt: a.finished_at ?? '',
  }));

  // Reviews of the cards made from each topic's lesson note.
  const noteIds = new Set(items.map((n) => n.noteId).filter((id): id is string => Boolean(id)));
  let reviews: { noteId: string; day: string; rating: Rating }[] = [];
  if (noteIds.size > 0) {
    const cards = (await liveData(db, userId, 'cards')).filter((c) => noteIds.has(c.note_id as string));
    const noteOfCard = new Map(cards.map((c) => [c.id, c.note_id as string]));
    const events = await liveData(db, userId, 'study_events', { column: 'type', value: 'review' });
    reviews = events
      .filter((e) => typeof e.card_id === 'string' && noteOfCard.has(e.card_id) && typeof e.rating === 'string')
      .map((e) => ({ noteId: noteOfCard.get(e.card_id as string)!, day: String(e.day), rating: e.rating as Rating }));
  }

  const evidence: TopicEvidence[] = items.map((node) => {
    const mine = quizzes.filter((q) => q.source.nodeId === node.id);
    const ids = new Set(mine.map((q) => q.id));
    return {
      node,
      quizzes: mine.map((q) => ({ id: q.id, questions: q.questions })),
      quizAttempts: quizAttempts.filter((a) => ids.has(a.quizId)),
      exercises: exercises.filter((x) => x.nodeId === node.id) as TopicEvidence['exercises'],
      attempts: attempts.filter((a) => a.nodeId === node.id) as TopicEvidence['attempts'],
      sessions: sessions.filter((s) => s.nodeId === node.id),
      outsideSeconds: outside.get(node.id) ?? 0,
      reviews: node.noteId ? reviews.filter((r) => r.noteId === node.noteId).map((r) => ({ day: r.day, rating: r.rating })) : [],
    };
  });
  return { evidence, exercises, attempts };
}

export async function learningProgress(db: Db, userId: string, pathId: string | undefined, timeZone: string | null, links: Links, now: Date = new Date()) {
  const zone = timeZone ?? 'UTC';
  const local = localNow(zone, now);

  if (!pathId) {
    const paths = await listPaths(db, userId);
    const nodes = await liveData(db, userId, 'path_nodes');
    return {
      learningPaths: paths.map((p) => {
        const c = completion(nodes.filter((n) => n.path_id === p.id).map((n) => ({ kind: n.kind, state: n.state }) as PathNode));
        return { id: p.id, title: p.title, status: p.status, topics: c.total, completed: c.done, percentComplete: c.percent, open: pathLinks(links, p.id) };
      }),
      next: 'Pass path_id for one path\'s full progress: topics, quizzes, exercises, mastery, upcoming sessions and weak topics.',
    };
  }

  const state = await loadPath(db, userId, pathId);
  const { path, nodes, sessions } = state;
  const { evidence, exercises, attempts } = await evidenceFor(db, userId, pathId, nodes, sessions);
  const mastery = pathMastery(evidence, now, dayIn(zone));
  const items = studyItems(nodes);
  const title = (id: string | null) => nodes.find((n) => n.id === id)?.title ?? '';

  const modules = inOrder(buildTree(nodes)).filter((n) => n.kind === 'module');
  const completedModules = modules
    .filter((m) => {
      const kids = items.filter((n) => n.parentId === m.id);
      return kids.length > 0 && kids.every((n) => n.state === 'completed' || n.state === 'skipped');
    })
    .map((m) => m.title);

  const quizTopics = evidence
    .map((e) => ({ e, m: mastery.topics.get(e.node.id)! }))
    .filter(({ m }) => m.quiz.attempts > 0)
    .map(({ e, m }) => ({ topic: e.node.title, attempts: m.quiz.attempts, firstPercent: m.quiz.first, latestPercent: m.quiz.latest, bestPercent: m.quiz.best }));
  const allFull = evidence.flatMap((e) => e.quizAttempts.filter((a) => a.mode === 'all'));

  const weakTopics = [...mastery.topics.values()]
    .filter((m) => m.level === 'struggling')
    .map((m) => ({ topicId: m.nodeId, topic: title(m.nodeId), signals: m.signals, repeatedMistakes: m.mistakes, stuckOn: m.stuck, stillNeeded: m.missing }));

  const revision = [...mastery.topics.values()]
    .filter((m) => m.revision.needed && m.revision.dueDay && !m.revision.done)
    .map((m) => ({ topic: title(m.nodeId), due: m.revision.dueDay!, overdue: m.revision.dueDay! <= local.day }))
    .sort((a, b) => a.due.localeCompare(b.due));
  const missed = sessions.filter((s) => s.status === 'missed').length;
  const recommendations = [
    ...revision.filter((r) => r.overdue).map((r) => `Revise "${r.topic}" now (a quiz or its flashcards): its revision check was due ${r.due}.`),
    ...weakTopics.map((w) => `Practise "${w.topic}" again: ${w.stillNeeded[0] ?? 'results show difficulty'}.`),
    ...(missed > 0 && path.status === 'active' ? [`${missed} session(s) were missed: create_learning_schedule plans the rest again from today.`] : []),
  ];

  const upcoming = sessions
    .filter((s) => s.status === 'planned' && (s.day > local.day || (s.day === local.day && s.startMinute + s.minutes > local.minute)))
    .sort((a, b) => a.day.localeCompare(b.day) || a.startMinute - b.startMinute)
    .slice(0, 10)
    .map((s) => ({ sessionId: s.id, date: s.day, start: clock(s.startMinute), end: clock(s.startMinute + s.minutes), kind: s.kind, topic: title(s.nodeId) }));

  const done = sessions.filter((s) => s.status === 'done');
  return {
    pathId,
    title: path.title,
    status: path.status,
    timeZone: zone,
    completion: completion(nodes),
    completedModules,
    completedTopics: items.filter((n) => n.state === 'completed').map((n) => ({ topic: n.title, completedAt: n.completedAt })),
    quizPerformance: {
      fullAttempts: allFull.length,
      averagePercent: allFull.length ? Math.round(allFull.reduce((s, a) => s + percentOf(a), 0) / allFull.length) : null,
      byTopic: quizTopics,
    },
    exercisePerformance: {
      exercises: exercises.length,
      attempted: new Set(attempts.map((a) => a.exerciseId)).size,
      passedAttempts: attempts.filter((a) => a.passed).length,
      failedAttempts: attempts.filter((a) => !a.passed).length,
    },
    mastery: { byLevel: mastery.counts, masteredPercent: mastery.masteredPercent },
    topics: items.map((n) => {
      const m = mastery.topics.get(n.id)!;
      return { topicId: n.id, topic: n.title, kind: n.kind, state: n.state, mastery: m.level, stillNeeded: m.missing };
    }),
    studied: { sessionsDone: done.length, minutes: Math.round(done.reduce((s, x) => s + x.seconds, 0) / 60), sessionsMissed: missed },
    upcomingSessions: upcoming,
    weakTopics,
    revisionDue: revision.slice(0, 10),
    recommendations,
    open: pathLinks(links, pathId),
  };
}
